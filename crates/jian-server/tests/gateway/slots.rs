//! Which instance serves a tenant: two gateways on one database, a tenant that belongs to the
//! other, an instance that dies, one that drains.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::future::BoxFuture;
use jian_protocol::client::{CLIENT_PATH, CLOSE_RECONNECT};
use jian_protocol::client::{ClientRequest, ClientResponse, DeltaPayload, Topic};
use jian_server::{Limit, RateLimiter, Settings, Verdict};
use jian_store::{SLOT_COUNT, SlotId, SlotOptions, TenantId, slot_of};
use tokio::time::Instant;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

use super::support::RawWorker;
use super::support::{Client, Gateway, closed_with, dial, http_request};

/// How long a test waits for something that must happen.
const WAIT: Duration = Duration::from_secs(20);

/// Short leases so a death is noticed in a second, with room to renew several times in one.
const FAST: SlotOptions = SlotOptions {
    lease: Duration::from_millis(1500),
    renew_every: Duration::from_millis(100),
    release_batch: 256,
};

/// A lease no test outlasts: only a release can explain a slot changing hands within it.
const LONG: SlotOptions = SlotOptions {
    lease: Duration::from_secs(60),
    renew_every: Duration::from_millis(100),
    release_batch: 256,
};

#[derive(Default)]
struct RevokeSessionOnTenantLookup {
    target: Mutex<Option<(Arc<jian_store::Database>, TenantId)>>,
    revoked: AtomicBool,
}

impl RevokeSessionOnTenantLookup {
    fn arm(&self, db: Arc<jian_store::Database>, tenant: TenantId) {
        *self.target.lock().unwrap() = Some((db, tenant));
    }
}

impl RateLimiter for RevokeSessionOnTenantLookup {
    fn take<'a>(&'a self, key: &'a str, _limit: Limit) -> BoxFuture<'a, Verdict> {
        Box::pin(async move {
            let target = self.target.lock().unwrap().clone();
            if let Some((db, tenant)) = target
                && key == format!("tenant:{tenant}")
                && !self.revoked.swap(true, Ordering::SeqCst)
            {
                db.revoke_sessions(&tenant).await.unwrap();
            }
            Verdict::Allowed
        })
    }
}

/// Polls until `done`, failing when it takes longer than `limit`.
async fn eventually(what: &str, limit: Duration, mut done: impl FnMut() -> bool) {
    let started = Instant::now();
    while !done() {
        assert!(started.elapsed() < limit, "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

fn slots() -> impl Iterator<Item = SlotId> {
    (0..SLOT_COUNT).filter_map(SlotId::new)
}

/// Two gateways that have settled: every slot is served by exactly one of them.
async fn pair(options: SlotOptions) -> (Gateway, Gateway) {
    let first = Gateway::start_with(Settings::default(), options).await;
    let second = first.join(Settings::default(), options).await;
    let (a, b) = (first.slots(), second.slots());
    eventually("an even split", WAIT, || {
        a.count() == 512 && b.count() == 512
    })
    .await;
    for slot in slots() {
        assert_ne!(a.owns_slot(slot), b.owns_slot(slot), "slot {slot}");
    }
    (first, second)
}

/// The first tenant name, in a sequence, that `wanted` accepts by its slot. The sequence starts
/// from a random prefix: tenant roles belong to the server that all the tests' databases share,
/// so the same names in two tests at once would collide.
fn tenant_where(wanted: impl Fn(SlotId) -> bool) -> TenantId {
    let prefix = jian_testkit::unique();
    (0..100_000)
        .filter_map(|number| TenantId::parse(&format!("t{prefix}n{number}")).ok())
        .find(|tenant| wanted(slot_of(tenant)))
        .unwrap()
}

#[tokio::test]
async fn a_client_socket_on_the_wrong_instance_reaches_the_owner() {
    let (first, second) = pair(FAST).await;
    let owner = tenant_where(|slot| first.slots().owns_slot(slot));
    let (token, _) = first.tenant(owner.as_str()).await;

    let mut client = Client::open(second.addr, &token).await;
    assert!(matches!(
        client
            .call(ClientRequest::ListMachines {
                cursor: None,
                limit: Some(100),
            })
            .await,
        Ok(ClientResponse::Machines(_))
    ));

    second.stop().await;
    first.stop().await;
}

#[tokio::test]
async fn a_machine_socket_on_the_wrong_instance_reaches_the_owner() {
    let (first, second) = pair(FAST).await;
    let owner = tenant_where(|slot| first.slots().owns_slot(slot));
    let (token, _) = first.tenant(owner.as_str()).await;
    let mut client = Client::open(first.addr, &token).await;
    let ClientResponse::MachineToken { token, .. } = client
        .call(ClientRequest::IssueMachine { name: "box".into() })
        .await
        .unwrap()
    else {
        panic!("expected a machine token");
    };

    RawWorker::welcomed(second.addr, &token, &["shell"]).await;

    second.stop().await;
    first.stop().await;
}

#[tokio::test]
async fn a_forwarded_socket_is_never_forwarded_again() {
    let (first, second) = pair(FAST).await;
    let owner = tenant_where(|slot| first.slots().owns_slot(slot));
    let (token, _) = first.tenant(owner.as_str()).await;
    let mut request = format!("ws://{}/v1/ws", second.addr)
        .into_client_request()
        .unwrap();
    request
        .headers_mut()
        .insert("authorization", format!("Bearer {token}").parse().unwrap());
    request
        .headers_mut()
        .insert("x-jian-forwarded", "1".parse().unwrap());
    let (mut socket, _) = connect_async(request).await.unwrap();
    assert_eq!(closed_with(&mut socket).await, Some(CLOSE_RECONNECT));

    second.stop().await;
    first.stop().await;
}

#[tokio::test]
async fn a_bad_token_is_refused_by_the_owner_after_forwarding() {
    let limiter = Arc::new(RevokeSessionOnTenantLookup::default());
    let first = Gateway::start_with_rate_limiter(Settings::default(), FAST, limiter.clone()).await;
    let tenant = tenant_where(|slot| slot.get() >= 900);
    first.tenant(tenant.as_str()).await;
    let context = first.db.tenant(tenant.clone()).await.unwrap();
    let session = first
        .db
        .start_session(&context, Duration::from_secs(60))
        .await
        .unwrap();
    limiter.arm(first.db.clone(), tenant.clone());
    let second = first.join(Settings::default(), FAST).await;
    eventually("the second instance to own the tenant", WAIT, || {
        second.slots().owns(&tenant)
    })
    .await;

    let (status, body) = http_request(
        first.addr,
        "GET",
        "/v1/me",
        Some(session.token.expose()),
        None,
    )
    .await;
    assert_eq!(status, 401, "{body}");
    assert!(limiter.revoked.load(Ordering::SeqCst));

    second.stop().await;
    first.stop().await;
}

#[tokio::test]
async fn an_http_write_on_the_wrong_instance_reaches_the_owners_sockets() {
    let (first, second) = pair(FAST).await;
    let owner = tenant_where(|slot| second.slots().owns_slot(slot));
    let (token, _) = first.tenant(owner.as_str()).await;
    let mut client = Client::open(second.addr, &token).await;
    assert!(matches!(
        client
            .call(ClientRequest::Subscribe {
                topic: Topic::Projects,
                resume: None,
            })
            .await,
        Ok(ClientResponse::Subscribed(_))
    ));

    let (status, body) = http_request(
        first.addr,
        "POST",
        "/v1/projects",
        Some(&token),
        Some(r#"{"name":"replica write"}"#),
    )
    .await;
    assert!(matches!(status, 200 | 201), "{status}: {body}");
    let delta = tokio::time::timeout(WAIT, client.delta())
        .await
        .expect("the owner's socket receives the HTTP write");
    assert!(matches!(delta.payload, DeltaPayload::ProjectUpdated(_)));
    for _ in 0..31 {
        let (status, body) = http_request(first.addr, "GET", "/v1/me", Some(&token), None).await;
        assert_eq!(status, 200, "{body}");
    }
    let (health, _) = http_request(first.addr, "GET", "/health", Some(&token), None).await;
    assert_eq!(health, 200);

    second.stop().await;
    first.stop().await;
}

#[tokio::test]
async fn when_the_owner_moves_the_client_gets_4004_and_lands_on_the_new_owner() {
    let first = Gateway::start_with(Settings::default(), FAST).await;
    let mut second = first.join(Settings::default(), FAST).await;
    eventually("the instances to share the slots", WAIT, || {
        first.slots().count() == 512 && second.slots().count() == 512
    })
    .await;
    let moving = tenant_where(|slot| second.slots().owns_slot(slot));
    let (token, _) = first.tenant(moving.as_str()).await;
    let mut client = Client::open(first.addr, &token).await;
    assert!(matches!(
        client
            .call(ClientRequest::ListMachines {
                cursor: None,
                limit: Some(100),
            })
            .await,
        Ok(ClientResponse::Machines(_))
    ));

    second.begin_drain().await;
    assert_eq!(closed_with(&mut client.socket).await, Some(CLOSE_RECONNECT));
    assert!(!second.slots().owns(&moving));
    second.finish_drain().await;
    eventually("the slot to be served by the new owner", WAIT, || {
        first.slots().owns(&moving)
    })
    .await;
    let mut reconnected = Client::open(first.addr, &token).await;
    assert!(matches!(
        reconnected
            .call(ClientRequest::ListMachines {
                cursor: None,
                limit: Some(100),
            })
            .await,
        Ok(ClientResponse::Machines(_))
    ));

    second.stop().await;
    first.stop().await;
}

#[tokio::test]
async fn an_instance_that_dies_hands_over_without_a_moment_of_two_owners() {
    let (mut first, second) = pair(FAST).await;
    let (a, b) = (first.slots(), second.slots());
    // The epoch of every slot b serves, to see that the ones it takes from a are new ones.
    let tenant = tenant_where(|slot| a.owns_slot(slot));
    let before = first.db.slot_rows().await.unwrap();

    first.crash();
    let started = Instant::now();
    // Looked at every few milliseconds, all slots each time: a slot served by both, or by
    // neither for good, fails here.
    loop {
        for slot in slots() {
            assert!(
                !(a.owns_slot(slot) && b.owns_slot(slot)),
                "slot {slot} is served by both instances"
            );
        }
        if b.count() == usize::from(SLOT_COUNT) {
            break;
        }
        assert!(started.elapsed() < WAIT, "b never took over: {}", b.count());
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert_eq!(a.count(), 0, "the dead instance still serves slots");
    assert!(b.owns(&tenant));
    // What changed hands has a higher epoch than before: the old owner is fenced.
    let after = second.db.slot_rows().await.unwrap();
    for (was, now) in before.iter().zip(&after) {
        assert!(now.live && now.epoch >= was.epoch, "slot {}", now.slot);
        if was.owner != now.owner {
            assert!(now.epoch > was.epoch, "slot {}", now.slot);
        }
    }

    second.stop().await;
    first.stop().await;
}

#[tokio::test]
async fn a_draining_instance_gives_its_slots_without_waiting_for_the_leases() {
    let (mut first, second) = pair(LONG).await;
    let (a, b) = (first.slots(), second.slots());
    let mine = tenant_where(|slot| a.owns_slot(slot));
    let (token, _) = first.tenant(mine.as_str()).await;
    let mut client = Client::open(first.addr, &token).await;

    first.begin_drain().await;
    // Serving stops at once, and the open socket is sent to reconnect.
    assert_eq!(a.count(), 0);
    assert_eq!(closed_with(&mut client.socket).await, Some(CLOSE_RECONNECT));
    assert!(
        !a.owns(&mine) && !b.owns(&mine),
        "the slot is in between owners"
    );
    let mut without_owner = dial(first.addr, CLIENT_PATH, Some(&token)).await.unwrap();
    assert_eq!(closed_with(&mut without_owner).await, Some(CLOSE_RECONNECT));

    let started = Instant::now();
    let report = first.finish_drain().await;
    assert_eq!((report.released, report.requeued), (512, 0));
    eventually("b to take every slot", WAIT, || {
        b.count() == usize::from(SLOT_COUNT)
    })
    .await;
    // The lease was a minute long.
    assert!(started.elapsed() < Duration::from_secs(10));
    assert!(b.owns(&mine));
    let rows = second.db.slot_rows().await.unwrap();
    assert!(rows.iter().all(|row| row.live && row.owner.is_some()));

    // A drained instance takes nothing back, and forwards new sockets to the new owner.
    let mut late = Client::open(first.addr, &token).await;
    assert!(matches!(
        late.call(ClientRequest::ListMachines {
            cursor: None,
            limit: Some(100),
        })
        .await,
        Ok(ClientResponse::Machines(_))
    ));

    second.stop().await;
    first.stop().await;
}
