//! An account made without its owner's address (a Telegram bot connected with a token): the
//! creator asks the panel for a code and sends `/start <code>` from their own chat, and only then
//! is that chat theirs. A wrong, replaced or used code names nobody, a claim never costs a run
//! nor counts as a stranger, and until it is made the gateway says why it cannot tell the creator.

use jian_channel_api::fake::FakeChannel;
use jian_channel_api::{
    ChannelEvent, ChannelKind, ChatId, ChatKind, InboundBody, InboundMessage, MessageId,
    OutboundContent, Participant, ParticipantId,
};
use jian_server::{Intake, ReplyError, receive};
use jian_store::{AgentId, ChannelAccount, ChannelStatus, PersonRole, Sender};
use jian_testkit::TwoTenants;
use serde_json::Value;

use super::channel_hub::{NUMBER, eventually, hub, quick};
use super::channels::{call, named_agent};
use super::support::{FAKE_KIND, Gateway};

const OWNER: &str = "5511900000001@fakechat.test";
const STRANGER: &str = "5511911110000@fakechat.test";
const LINKED: &str = "Linked: you are my creator here now.";
const REFUSED: &str = "That link has expired or was already used. Make a new one in Jian.";

fn said(from: &str, id: &str, text: &str) -> InboundMessage {
    InboundMessage {
        id: MessageId::new(id),
        chat: ChatId::new(from),
        chat_kind: ChatKind::Direct,
        sender: Participant {
            id: ParticipantId::new(from),
            display_name: Some("Zed".to_owned()),
            is_admin: false,
        },
        from_self: false,
        at_ms: 1,
        reply_to: None,
        body: InboundBody::Text {
            text: text.to_owned(),
        },
    }
}

/// The answers the fake sent to `chat`, oldest first.
fn answers_to(fake: &FakeChannel, chat: &str) -> Vec<String> {
    fake.sent()
        .into_iter()
        .filter(|m| m.chat.as_str() == chat)
        .filter_map(|m| match m.content {
            OutboundContent::Text(text) => Some(text),
            OutboundContent::Media { .. } => None,
        })
        .collect()
}

async fn code_for(gateway: &Gateway, token: &str, account: &ChannelAccount) -> (u16, Value) {
    let path = format!("/v1/channels/{}/owner-code", account.id);
    call(gateway, "POST", &path, token, None).await
}

/// A connected account of a new agent, made the way the panel makes a bot's: no owner address.
async fn ownerless(gateway: &Gateway, tenants: &TwoTenants) -> (AgentId, ChannelAccount) {
    let a = &tenants.a;
    let agent = AgentId::new(named_agent(gateway, &a.session, "pear").await);
    let db = &gateway.db;
    let account = db
        .create_channel_account(&a.ctx, &agent, FAKE_KIND, None)
        .await
        .unwrap();
    assert!(
        db.bind_channel_address(&a.ctx, &account.id, NUMBER)
            .await
            .unwrap()
    );
    db.set_channel_status(&a.ctx, &account.id, ChannelStatus::Connected)
        .await
        .unwrap();
    (agent, account)
}

#[tokio::test]
async fn only_the_owner_code_sent_back_from_the_chat_names_the_creator() {
    let gateway = Gateway::start(jian_server::Settings::default()).await;
    let tenants = TwoTenants::seed(&gateway.db).await;
    let (agent, account) = ownerless(&gateway, &tenants).await;
    let ctx = &tenants.a.ctx;
    let db = &gateway.db;
    let fake = FakeChannel::new(ChannelKind::new(FAKE_KIND));
    let hub = hub(&gateway, quick(), &fake);
    assert_eq!(hub.reconcile().await.unwrap(), 1);
    eventually("the connection", async || fake.connections().len() == 1).await;

    // Nobody knows where the creator is yet, and the error says so rather than "not connected".
    assert!(matches!(
        hub.tell_creator(ctx, &agent, "hello").await,
        Err(ReplyError::NoCreatorIdentity)
    ));

    // Another workspace cannot ask for the account's code.
    let (status, _) = code_for(&gateway, &tenants.b.session, &account).await;
    assert_eq!(status, 404);
    let (status, first) = code_for(&gateway, &tenants.a.session, &account).await;
    assert_eq!(status, 200, "{first}");
    let first = first["code"].as_str().unwrap().to_owned();
    // A second code replaces the first.
    let (status, made) = code_for(&gateway, &tenants.a.session, &account).await;
    assert_eq!(status, 200, "{made}");
    let code = made["code"].as_str().unwrap().to_owned();
    assert_eq!(code.len(), 32);
    assert_ne!(code, first);
    assert!(made["expiresAtMs"].as_i64().unwrap() > 0);
    // This gateway does not hold the connection (the test's hub does), so there is no link to
    // open, only the command to type.
    assert!(made["link"].is_null());

    // A code that is not the one waiting, and the replaced one, name nobody.
    let wrong = "0123456789abcdef0123456789abcdef";
    fake.push(ChannelEvent::Message(said(
        OWNER,
        "w1",
        &format!("/start {wrong}"),
    )));
    fake.push(ChannelEvent::Message(said(
        OWNER,
        "w2",
        &format!("/start {first}"),
    )));
    eventually("both refusals", async || {
        answers_to(&fake, OWNER).len() == 2
    })
    .await;
    assert!(answers_to(&fake, OWNER).iter().all(|t| t == REFUSED));
    assert_eq!(
        db.resolve_sender(ctx, &account, OWNER).await.unwrap(),
        Sender::Unknown
    );

    // The one waiting makes the sender the creator on this channel.
    fake.push(ChannelEvent::Message(said(
        OWNER,
        "c1",
        &format!("/start {code}"),
    )));
    eventually("the creator hears it was linked", async || {
        answers_to(&fake, OWNER).len() == 3
    })
    .await;
    assert_eq!(answers_to(&fake, OWNER)[2], LINKED);
    let account = db.channel_account(ctx, &account.id).await.unwrap().unwrap();
    assert_eq!(account.owner_address.as_deref(), Some(OWNER));
    assert!(matches!(
        db.resolve_sender(ctx, &account, OWNER).await.unwrap(),
        Sender::Person(p) if p.role == PersonRole::Creator
    ));
    hub.tell_creator(ctx, &agent, "a note").await.unwrap();
    assert_eq!(answers_to(&fake, OWNER).last().unwrap(), "a note");

    // Used once, it names nobody else.
    fake.push(ChannelEvent::Message(said(
        STRANGER,
        "s1",
        &format!("/start {code}"),
    )));
    eventually("the stranger is refused", async || {
        answers_to(&fake, STRANGER).len() == 1
    })
    .await;
    assert_eq!(answers_to(&fake, STRANGER)[0], REFUSED);
    assert_eq!(
        db.resolve_sender(ctx, &account, STRANGER).await.unwrap(),
        Sender::Unknown
    );
    // No claim, taken or refused, was a stranger's message: nothing reached the agent's inbox.
    assert!(
        db.pending_events(ctx, &agent, i64::MAX, 100)
            .await
            .unwrap()
            .is_empty()
    );

    hub.shutdown().await;
    gateway.stop().await;
}

#[tokio::test]
async fn an_owner_code_works_only_on_the_account_it_was_made_for() {
    let gateway = Gateway::start(jian_server::Settings::default()).await;
    let tenants = TwoTenants::seed(&gateway.db).await;
    let (_, account) = ownerless(&gateway, &tenants).await;
    let db = &gateway.db;
    let (_, made) = code_for(&gateway, &tenants.a.session, &account).await;
    let code = made["code"].as_str().unwrap().to_owned();

    // The other workspace's account, of an agent with no owner either.
    let b = &tenants.b;
    let plum = AgentId::new(named_agent(&gateway, &b.session, "plum").await);
    let theirs = db
        .create_channel_account(&b.ctx, &plum, FAKE_KIND, None)
        .await
        .unwrap();
    let claim = said(STRANGER, "x1", &format!("/start {code}"));
    let answer = receive(db, &b.ctx, &theirs, &claim).await.unwrap();
    assert_eq!(
        answer,
        Intake::Decision {
            reply: REFUSED.to_owned()
        }
    );
    assert_eq!(
        db.resolve_sender(&b.ctx, &theirs, STRANGER).await.unwrap(),
        Sender::Unknown
    );

    // The code is still good where it belongs.
    let claim = said(OWNER, "x2", &format!("/start {code}"));
    let answer = receive(db, &tenants.a.ctx, &account, &claim).await.unwrap();
    assert_eq!(
        answer,
        Intake::Decision {
            reply: LINKED.to_owned()
        }
    );
    gateway.stop().await;
}
