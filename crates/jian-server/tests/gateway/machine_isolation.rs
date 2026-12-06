//! That a machine, what is told of it and what is sent to it stay inside their tenant.

use std::time::Duration;

use futures_util::SinkExt;
use jian_protocol::client::{
    ClientRequest, ClientResponse, DeltaPayload, ErrorCode, Resume, Topic,
};
use jian_protocol::machine::{GatewayMessage, TaskResult, WorkerMessage};
use jian_server::DispatchError;
use tokio_tungstenite::tungstenite::Message;
use tokio_util::sync::CancellationToken;

use super::isolation::start;
use super::machine_sockets::shell;
use super::support::{Client, RawWorker, http_get};

/// Not a fixed wait for something to happen: how long to watch for something that must not.
const QUIET: Duration = Duration::from_millis(300);

#[tokio::test]
async fn client_requests_aimed_at_the_other_tenant_find_nothing() {
    let (gateway, tenants) = start().await;
    let addr = gateway.addr;
    for (actor, victim) in tenants.crossings() {
        let mut owner = Client::open(addr, &actor.owner_token).await;
        let mut phone = Client::open(addr, &actor.device_token).await;

        // Lists hold the actor's machine and never the victim's, with or without a cursor.
        for cursor in [None, Some("0".to_owned())] {
            let ClientResponse::Machines(page) = owner
                .call(ClientRequest::ListMachines {
                    cursor,
                    limit: Some(100),
                })
                .await
                .unwrap()
            else {
                panic!("expected a page");
            };
            let ids: Vec<&str> = page
                .items
                .iter()
                .map(|machine| machine.id.as_str())
                .collect();
            assert_eq!(ids, [actor.machine.id.as_str()]);
        }

        // A victim's id is "no such" to the actor, word for word what an id that never existed
        // gets: nothing tells that it exists elsewhere.
        let unknown_machine = "mch_never_existed".to_owned();
        let unknown_device = "dev_never_existed".to_owned();
        for (aimed, unknown) in [
            (
                ClientRequest::RotateMachine {
                    id: victim.machine.id.clone().into(),
                },
                ClientRequest::RotateMachine {
                    id: unknown_machine.clone().into(),
                },
            ),
            (
                ClientRequest::RevokeMachine {
                    id: victim.machine.id.clone().into(),
                },
                ClientRequest::RevokeMachine {
                    id: unknown_machine.into(),
                },
            ),
            (
                ClientRequest::RotateDevice {
                    id: victim.device.id.clone(),
                },
                ClientRequest::RotateDevice {
                    id: unknown_device.clone(),
                },
            ),
            (
                ClientRequest::RevokeDevice {
                    id: victim.device.id.clone(),
                },
                ClientRequest::RevokeDevice {
                    id: unknown_device.clone(),
                },
            ),
        ] {
            let refused = owner.call(aimed.clone()).await.unwrap_err();
            assert_eq!(refused.code, ErrorCode::NotFound, "{aimed:?}");
            assert_eq!(refused, owner.call(unknown).await.unwrap_err(), "{aimed:?}");
            // A phone is the person too: the same answer, and nothing of the victim.
            assert_eq!(
                refused,
                phone.call(aimed.clone()).await.unwrap_err(),
                "{aimed:?}"
            );
        }

        // What the actor issues is the actor's: it is in its list and not in the victim's.
        let ClientResponse::MachineToken { machine, .. } = owner
            .call(ClientRequest::IssueMachine {
                name: "made by the actor".into(),
            })
            .await
            .unwrap()
        else {
            panic!("expected a token");
        };
        assert!(
            gateway
                .db
                .machine(
                    &victim.ctx,
                    &jian_store::MachineId::new(machine.id.as_str())
                )
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            gateway
                .db
                .machine(&actor.ctx, &jian_store::MachineId::new(machine.id.as_str()))
                .await
                .unwrap()
                .is_some()
        );

        // The victim is as it was: not revoked, not rotated, its tokens still open it.
        let kept = gateway
            .db
            .machine(&victim.ctx, &victim.machine_id())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(kept.revoked, victim.machine.revoked);
        assert_eq!(
            http_get(addr, "/v1/me", Some(&victim.machine_token))
                .await
                .0,
            200
        );
        assert_eq!(
            http_get(addr, "/v1/me", Some(&victim.device_token)).await.0,
            200
        );
    }
    gateway.stop().await;
}

#[tokio::test]
async fn a_delta_reaches_only_its_own_tenants_subscribers() {
    let (gateway, tenants) = start().await;
    let addr = gateway.addr;
    for (actor, victim) in tenants.crossings() {
        let mut watcher = Client::open(addr, &actor.owner_token).await;
        let mut owner = Client::open(addr, &victim.owner_token).await;
        let subscribe = || ClientRequest::Subscribe {
            topic: Topic::Machines,
            resume: None,
        };
        let ClientResponse::Subscribed(baseline) = watcher.call(subscribe()).await.unwrap() else {
            panic!("expected a subscription");
        };
        let ClientResponse::Subscribed(own) = owner.call(subscribe()).await.unwrap() else {
            panic!("expected a subscription");
        };
        // The victim changes things: issues a machine and brings a worker online.
        let ClientResponse::MachineToken { machine, token } = owner
            .call(ClientRequest::IssueMachine {
                name: "made by the victim".into(),
            })
            .await
            .unwrap()
        else {
            panic!("expected a token");
        };
        let worker = RawWorker::welcomed(addr, &token, &["shell"]).await;
        // The machine is issued, then comes online.
        for _ in 0..2 {
            let DeltaPayload::Machine(seen) = owner.delta().await.payload else {
                panic!("expected a machine");
            };
            assert_eq!(seen.id.as_str(), machine.id.as_str());
        }
        assert!(
            watcher.quiet(QUIET).await,
            "a delta of {} reached a subscriber of {}",
            victim.id,
            actor.id
        );
        // Going offline is a delta too; take it here, so it cannot land in the next crossing,
        // where the actor is this victim and the delta would be its own.
        drop(worker);
        owner.delta().await;

        // A client that resumes from where its own topic stood replays none of the victim's
        // deltas, which are numbered above that: topic and numbers are the tenant's own.
        let mut late = Client::open(addr, &actor.owner_token).await;
        let ClientResponse::Subscribed(subscribed) = late
            .call(ClientRequest::Subscribe {
                topic: Topic::Machines,
                resume: Some(Resume {
                    epoch: own.epoch.clone(),
                    seq: baseline.seq,
                }),
            })
            .await
            .unwrap()
        else {
            panic!("expected a subscription");
        };
        assert_eq!(subscribed.replayed, 0);
        assert!(late.quiet(QUIET).await);
        assert!(matches!(
            watcher
                .call(ClientRequest::Unsubscribe {
                    topic: Topic::Machines
                })
                .await,
            Ok(ClientResponse::Unsubscribed)
        ));
    }
    gateway.stop().await;
}

/// The worker's side of a result, sent by hand: what a worker of another tenant would do with a
/// task id it was never given.
async fn send_result(worker: &mut RawWorker, id: &str) {
    let message = WorkerMessage::Result(TaskResult::failed(id.to_owned(), "forged"));
    worker
        .socket
        .send(Message::text(serde_json::to_string(&message).unwrap()))
        .await
        .unwrap();
}

#[tokio::test]
async fn a_worker_of_one_tenant_neither_gets_nor_answers_the_others_tasks() {
    let (gateway, tenants) = start().await;
    let addr = gateway.addr;
    let hub = gateway.state.hub.clone();
    for (actor, victim) in tenants.crossings() {
        let mut theirs = RawWorker::welcomed(addr, &victim.machine_token, &["shell"]).await;
        let mut ours = RawWorker::welcomed(addr, &actor.machine_token, &["shell"]).await;
        let never = CancellationToken::new();

        // An order for the victim's machine, in the actor's name, finds no such machine, and the
        // actor's own machine is just as unreachable in the victim's.
        for (tenant, machine) in [
            (&actor.id, victim.machine_id()),
            (&victim.id, actor.machine_id()),
        ] {
            let refused = hub
                .dispatch(
                    tenant,
                    &machine,
                    shell("true"),
                    Duration::from_secs(1),
                    &never,
                )
                .await;
            assert_eq!(refused.unwrap_err(), DispatchError::Offline);
        }

        // The victim's task goes to the victim's worker only.
        let run = tokio::spawn({
            let (hub, tenant, machine) = (hub.clone(), victim.id.clone(), victim.machine_id());
            let never = never.clone();
            async move {
                hub.dispatch(
                    &tenant,
                    &machine,
                    shell("true"),
                    Duration::from_secs(30),
                    &never,
                )
                .await
            }
        });
        let GatewayMessage::Task(task) = theirs.next().await else {
            panic!("the victim's worker was not sent its task");
        };
        assert!(
            tokio::time::timeout(QUIET, ours.next()).await.is_err(),
            "the actor's worker was sent the victim's task"
        );

        // The actor's worker answers it with the id it overheard: the gateway acknowledges it
        // and the task stays unanswered.
        send_result(&mut ours, task.id.as_str()).await;
        assert!(matches!(
            ours.next().await,
            GatewayMessage::ResultAck { .. }
        ));
        assert!(
            !run.is_finished(),
            "a result from the wrong tenant finished the task"
        );

        // The victim's own worker still can.
        let message = WorkerMessage::Result(TaskResult {
            id: task.id.clone(),
            exit_code: Some(0),
            ..TaskResult::default()
        });
        theirs
            .socket
            .send(Message::text(serde_json::to_string(&message).unwrap()))
            .await
            .unwrap();
        let result = run.await.unwrap().unwrap();
        assert_eq!(result.exit_code, Some(0));
        assert_ne!(result.stderr, "forged");
    }
    gateway.stop().await;
}

/// A task is something only the gateway sends. A worker that sends one, in the frame the gateway
/// would send, is cut off, and the task reaches the screen of no machine, its own included.
#[tokio::test]
async fn a_machine_token_cannot_send_a_computer_task() {
    use jian_protocol::machine::{ComputerAction, ComputerTask, TaskSpec};

    let spec = TaskSpec::Computer(ComputerTask {
        action: ComputerAction::Screenshot,
        coordinate: None,
        start_coordinate: None,
        text: None,
        key: None,
        scroll_direction: None,
        scroll_amount: None,
        duration: None,
        session: None,
        after: false,
    });
    Box::pin(a_forged_task_is_cut_off(&spec, &["computer-linux"])).await;
}

/// The same for the browser of a machine: no worker drives another's pages.
#[tokio::test]
async fn a_machine_token_cannot_send_a_browser_task() {
    use jian_protocol::machine::{BrowserTask, CAP_BROWSER, TaskSpec};

    let spec = TaskSpec::Browser(BrowserTask::Open { name: None });
    Box::pin(a_forged_task_is_cut_off(&spec, &[CAP_BROWSER])).await;
}

async fn a_forged_task_is_cut_off(spec: &jian_protocol::machine::TaskSpec, caps: &[&str]) {
    use futures_util::StreamExt;
    use jian_protocol::machine::{Task, TaskId};

    let (gateway, tenants) = start().await;
    let addr = gateway.addr;
    for (actor, victim) in tenants.crossings() {
        let mut theirs = RawWorker::welcomed(addr, &victim.machine_token, caps).await;
        let mut ours = RawWorker::welcomed(addr, &actor.machine_token, caps).await;
        let forged = GatewayMessage::Task(Task {
            id: TaskId::from("forged"),
            timeout_ms: 1000,
            spec: spec.clone(),
        });
        ours.socket
            .send(Message::text(serde_json::to_string(&forged).unwrap()))
            .await
            .unwrap();

        // Cut off for a message a worker never sends.
        let closed = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                match ours.socket.next().await {
                    Some(Ok(Message::Close(frame))) => return frame.map(|f| u16::from(f.code)),
                    Some(Ok(_)) => {}
                    _ => return None,
                }
            }
        })
        .await
        .expect("the gateway closed the socket");
        assert_eq!(closed, Some(1008));
        assert!(
            tokio::time::timeout(QUIET, theirs.next()).await.is_err(),
            "the victim's worker was sent the forged task"
        );
    }
    gateway.stop().await;
}
