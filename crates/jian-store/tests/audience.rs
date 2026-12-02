//! Who hears the text an agent is writing: somebody taken out hears nothing more from the moment
//! the call that took them out returns, whichever way they were, and text costs no read each time.

// Helpers here are not `#[test]` functions, so clippy's tests-may-unwrap does not reach them.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use jian_core::{ThreadKind, Visibility};
use jian_store::{
    AccountId, Agent, AgentPatch, Database, NewAgent, NewThread, Role, ThreadId, TokenHash, Viewer,
    Who,
};
use jian_testkit::{Side, TestDb, TwoTenants, Withheld};

const SCRATCH: &str = env!("CARGO_TARGET_TMPDIR");
const TTL: Duration = Duration::from_secs(3600);

fn admin(side: &Side) -> Viewer {
    Viewer {
        account: side.admin.account_id.clone(),
        admin: true,
    }
}

async fn agent(db: &Database, side: &Side, visibility: Visibility) -> Agent {
    let new = NewAgent {
        name: "pear".to_owned(),
        description: String::new(),
        role: None,
        instructions: "be brief".to_owned(),
        avatar: None,
        visibility,
        viewers: Vec::new(),
    };
    db.create_agent(&side.ctx, &admin(side), &new)
        .await
        .unwrap()
}

/// A group of the admin, the member and an agent everyone sees.
async fn group(db: &Database, side: &Side) -> (ThreadId, Agent) {
    let agent = agent(db, side, Visibility::Workspace).await;
    let new = NewThread {
        kind: ThreadKind::Group,
        title: None,
        members: vec![side.member.account_id.clone()],
        agents: vec![agent.id.clone()],
    };
    let thread = db
        .create_thread(&side.ctx, &admin(side), &new)
        .await
        .unwrap()
        .unwrap();
    (thread.id, agent)
}

async fn hears(db: &Database, side: &Side, thread: &ThreadId, who: &AccountId) -> bool {
    db.text_audience(&side.ctx, thread)
        .await
        .unwrap()
        .contains(who)
}

/// Text to the thread without a pause, while `take_out` runs: none of what begins after it
/// returned may be for `who`.
async fn never_after<F: Future<Output = ()>>(
    db: &Arc<Database>,
    side: &Side,
    thread: &ThreadId,
    who: &AccountId,
    take_out: F,
) {
    assert!(hears(db, side, thread, who).await);
    let (out, stop) = (
        Arc::new(AtomicBool::new(false)),
        Arc::new(AtomicBool::new(false)),
    );
    let writers: Vec<_> = (0..3)
        .map(|_| {
            let (db, ctx, thread, who) =
                (db.clone(), side.ctx.clone(), thread.clone(), who.clone());
            let (out, stop) = (out.clone(), stop.clone());
            tokio::spawn(async move {
                let mut late = 0;
                while !stop.load(Ordering::SeqCst) {
                    let already = out.load(Ordering::SeqCst);
                    let audience = db.text_audience(&ctx, &thread).await.unwrap();
                    late += usize::from(already && audience.contains(&who));
                    tokio::task::yield_now().await;
                }
                late
            })
        })
        .collect();
    tokio::time::sleep(Duration::from_millis(5)).await;
    take_out.await;
    out.store(true, Ordering::SeqCst);
    assert!(!hears(db, side, thread, who).await, "right after");
    tokio::time::sleep(Duration::from_millis(40)).await;
    stop.store(true, Ordering::SeqCst);
    for writer in writers {
        assert_eq!(writer.await.unwrap(), 0, "text reached who was taken out");
    }
}

/// The test's database as several tasks hold it. It is not closed in the end: its test's database
/// is removed with whatever is still connected.
async fn shared() -> (Arc<Database>, jian_testkit::TestDatabase, TwoTenants) {
    let home = jian_testkit::TestDatabase::create(SCRATCH).await;
    let db = Database::open(jian_store::DatabaseSource::External(home.url.clone()))
        .await
        .unwrap()
        .with_master_keys(jian_testkit::master_keys());
    db.migrate().await.unwrap();
    let tenants = TwoTenants::seed(&db).await;
    (Arc::new(db), home, tenants)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_member_taken_out_of_a_group_hears_nothing_more_at_once() {
    let (db, home, tenants) = shared().await;
    let a = &tenants.a;
    let who = a.member.account_id.clone();
    let leaving = Who::Member(who.clone());
    let (thread, _) = group(&db, a).await;
    for _ in 0..20 {
        never_after(&db, a, &thread, &who, async {
            let done = db
                .remove_participant(&a.ctx, &admin(a), &thread, &leaving)
                .await;
            assert!(done.unwrap());
        })
        .await;
        // And somebody put in hears at once too.
        db.add_participant(&a.ctx, &admin(a), &thread, &leaving)
            .await
            .unwrap()
            .unwrap();
    }
    home.remove().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn whoever_no_longer_sees_an_agent_of_the_thread_hears_nothing_more_at_once() {
    let (db, home, tenants) = shared().await;
    let a = &tenants.a;
    let who = a.member.account_id.clone();
    let patch = |visibility, viewers| AgentPatch {
        visibility: Some(visibility),
        viewers: Some(viewers),
        ..AgentPatch::default()
    };
    for _ in 0..5 {
        // Its visibility is narrowed to some people, they among them, and then to the others.
        let (thread, agent) = group(&db, a).await;
        let some = patch(Visibility::Members, vec![who.clone()]);
        db.update_agent(&a.ctx, &admin(a), &agent.id, &some)
            .await
            .unwrap();
        never_after(&db, a, &thread, &who, async {
            let others = patch(Visibility::Members, vec![a.peer.account_id.clone()]);
            db.update_agent(&a.ctx, &admin(a), &agent.id, &others)
                .await
                .unwrap()
                .unwrap();
        })
        .await;

        // It becomes its maker's alone.
        let (thread, agent) = group(&db, a).await;
        never_after(&db, a, &thread, &who, async {
            let private = patch(Visibility::Private, Vec::new());
            db.update_agent(&a.ctx, &admin(a), &agent.id, &private)
                .await
                .unwrap()
                .unwrap();
        })
        .await;

        // One they do not see is put in the thread.
        let (thread, _) = group(&db, a).await;
        let hidden = self::agent(&db, a, Visibility::Private).await;
        never_after(&db, a, &thread, &who, async {
            db.add_participant(&a.ctx, &admin(a), &thread, &Who::Agent(hidden.id.clone()))
                .await
                .unwrap()
                .unwrap();
        })
        .await;
    }
    home.remove().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_admin_who_is_disabled_hears_nothing_more_of_the_chats_they_managed_at_once() {
    let (db, home, tenants) = shared().await;
    for (side, whole_account) in [(&tenants.a, false), (&tenants.b, true)] {
        let who = side.admin.account_id.clone();
        // The tenant keeps an admin when this one goes.
        db.set_member_role(&side.ctx, &side.peer.account_id, Role::Admin)
            .await
            .unwrap()
            .unwrap();
        // The member's agent: the admin sees its chats for being an admin, and for nothing else.
        let maker = Viewer {
            account: side.member.account_id.clone(),
            admin: false,
        };
        let new = NewAgent {
            name: "fig".to_owned(),
            description: String::new(),
            role: None,
            instructions: String::new(),
            avatar: None,
            visibility: Visibility::Workspace,
            viewers: Vec::new(),
        };
        // Made as an admin lets a member make one.
        let allowed = Viewer {
            admin: true,
            ..maker.clone()
        };
        let agent = db.create_agent(&side.ctx, &allowed, &new).await.unwrap();
        let account = db
            .create_channel_account(&side.ctx, &maker, &agent.id, "whatsapp", None)
            .await
            .unwrap();
        let thread = db
            .open_channel_thread(&side.ctx, &account, "chat-1", "Ann", ("u1", "Ann"))
            .await
            .unwrap();
        assert!(hears(&db, side, &thread, &maker.account).await);
        never_after(&db, side, &thread, &who, async {
            if whole_account {
                db.disable_account(&who).await.unwrap().unwrap();
            } else {
                db.disable_member(&side.ctx, &who).await.unwrap().unwrap();
            }
        })
        .await;
        assert!(hears(&db, side, &thread, &maker.account).await);
    }
    home.remove().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_admin_who_is_demoted_hears_nothing_more_of_the_chats_they_managed_at_once() {
    let (db, home, tenants) = shared().await;
    for side in [&tenants.a, &tenants.b] {
        let who = side.peer.account_id.clone();
        // The peer is made an admin first; the tenant's own admin stays.
        db.set_member_role(&side.ctx, &who, Role::Admin)
            .await
            .unwrap()
            .unwrap();
        // The member's agent: the admin sees its chats for being an admin, and for nothing else.
        let maker = Viewer {
            account: side.member.account_id.clone(),
            admin: false,
        };
        let new = NewAgent {
            name: "fig".to_owned(),
            description: String::new(),
            role: None,
            instructions: String::new(),
            avatar: None,
            visibility: Visibility::Workspace,
            viewers: Vec::new(),
        };
        // Made as an admin lets a member make one.
        let allowed = Viewer {
            admin: true,
            ..maker.clone()
        };
        let agent = db.create_agent(&side.ctx, &allowed, &new).await.unwrap();
        let account = db
            .create_channel_account(&side.ctx, &maker, &agent.id, "whatsapp", None)
            .await
            .unwrap();
        let thread = db
            .open_channel_thread(&side.ctx, &account, "chat-1", "Ann", ("u1", "Ann"))
            .await
            .unwrap();
        assert!(hears(&db, side, &thread, &maker.account).await);
        never_after(&db, side, &thread, &who, async {
            db.set_member_role(&side.ctx, &who, Role::Member)
                .await
                .unwrap()
                .unwrap();
        })
        .await;
        assert!(hears(&db, side, &thread, &maker.account).await);
    }
    home.remove().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_admin_who_comes_back_by_invitation_hears_the_chats_they_manage_at_once() {
    let (db, home, tenants) = shared().await;
    for side in [&tenants.a, &tenants.b] {
        let who = side.admin.account_id.clone();
        db.set_member_role(&side.ctx, &side.peer.account_id, Role::Admin)
            .await
            .unwrap()
            .unwrap();
        // The member's agent: the admin sees its chats for being an admin, and for nothing else.
        let maker = Viewer {
            account: side.member.account_id.clone(),
            admin: false,
        };
        let new = NewAgent {
            name: "fig".to_owned(),
            description: String::new(),
            role: None,
            instructions: String::new(),
            avatar: None,
            visibility: Visibility::Workspace,
            viewers: Vec::new(),
        };
        let allowed = Viewer {
            admin: true,
            ..maker.clone()
        };
        let agent = db.create_agent(&side.ctx, &allowed, &new).await.unwrap();
        let account = db
            .create_channel_account(&side.ctx, &maker, &agent.id, "whatsapp", None)
            .await
            .unwrap();
        let thread = db
            .open_channel_thread(&side.ctx, &account, "chat-1", "Ann", ("u1", "Ann"))
            .await
            .unwrap();
        db.disable_member(&side.ctx, &who).await.unwrap().unwrap();
        // Remembered without them, so only the change itself can put them back at once.
        assert!(!hears(&db, side, &thread, &who).await);

        let invite = db
            .create_invite(&side.ctx, &side.admin.email, Role::Admin, None, TTL)
            .await
            .unwrap();
        let token = TokenHash::of(invite.token.expose());
        let back = db.accept_invite(&token, None).await.unwrap();
        assert_eq!(back.member.role, Role::Admin);
        assert!(hears(&db, side, &thread, &who).await);
        assert!(hears(&db, side, &thread, &maker.account).await);
    }
    home.remove().await;
}

#[tokio::test]
async fn text_that_follows_text_asks_the_database_nothing_and_not_for_long() {
    let test = TestDb::start(SCRATCH).await;
    let a = TwoTenants::seed(&test.db).await.a;
    let (thread, _) = group(&test.db, &a).await;
    let who = &a.member.account_id;
    assert!(hears(&test.db, &a, &thread, who).await);
    // Nobody can read who is in a thread while this is held.
    let withheld = Withheld::table(&test.url, &a.ctx, "thread_participants").await;
    let wait = Duration::from_millis(100);
    let at_once = tokio::time::timeout(wait, hears(&test.db, &a, &thread, who)).await;
    assert!(at_once.expect("it was read again"));
    // Past its age it is read again, and everything else always is.
    let kept = test.db.thread_audience(&a.ctx, &thread);
    assert!(tokio::time::timeout(wait, kept).await.is_err());
    tokio::time::sleep(Duration::from_millis(300)).await;
    let old = tokio::time::timeout(wait, hears(&test.db, &a, &thread, who)).await;
    assert!(old.is_err(), "it was remembered for longer than it may be");
    withheld.release().await;
    test.stop().await;
}

#[tokio::test]
async fn one_tenants_audience_is_never_anothers() {
    let test = TestDb::start(SCRATCH).await;
    let tenants = TwoTenants::seed(&test.db).await;
    for (actor, victim) in tenants.crossings() {
        let (thread, _) = group(&test.db, victim).await;
        assert!(hears(&test.db, victim, &thread, &victim.member.account_id).await);
        // The victim's thread, remembered a moment ago, asked for as the actor.
        let crossed = test.db.text_audience(&actor.ctx, &thread).await.unwrap();
        assert!(crossed.is_empty(), "{crossed:?}");
    }
    test.stop().await;
}
