//! Files attached to messages, against a real Postgres: what an agent sees before and after they
//! are sent, that one is in one message only, and that they go with it.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
#![allow(
    clippy::assert_is_empty,
    reason = "a bare is_empty() assert reads better than assert_eq! against a typed empty array"
)]

use jian_core::{FileKind, MessagePart, MessageParts, ThreadKind};
use jian_store::{
    AttachedImage, Attachment, AttachmentId, MAX_ATTACHMENT_BYTES, NewAgent, NewMessage, NewThread,
    Quotas, StoreError, ThreadId, Window,
};
use jian_testkit::{Side, TestDb, TwoTenants};

const SCRATCH: &str = env!("CARGO_TARGET_TMPDIR");
const PNG: &[u8] = b"\x89PNG\r\n\x1a\nimage";

struct World {
    test: TestDb,
    side: Side,
    other: Side,
    thread: ThreadId,
}

/// A group of the owner's with an agent.
async fn world() -> World {
    let test = TestDb::start(SCRATCH).await;
    let two = TwoTenants::seed(&test.db).await;
    let (side, other) = (two.a, two.b);
    let agent = NewAgent {
        name: "pear".to_owned(),
        description: String::new(),
        role: None,
        instructions: String::new(),
        avatar: None,
    };
    let agent = test.db.create_agent(&side.ctx, &agent).await;
    let new = NewThread {
        kind: ThreadKind::Group,
        title: None,
        agents: vec![agent.unwrap().id],
    };
    let thread = test.db.create_thread(&side.ctx, &new).await;
    let thread = thread.unwrap().unwrap().id;
    World {
        test,
        side,
        other,
        thread,
    }
}

impl World {
    async fn add(&self, name: &str, bytes: &[u8]) -> Attachment {
        self.test
            .db
            .add_attachment(&self.side.ctx, &self.thread, name, None, bytes)
            .await
            .unwrap()
            .unwrap()
    }

    async fn reads(&self, id: &AttachmentId) -> bool {
        let db = &self.test.db;
        db.read_attachment(&self.side.ctx, &self.thread, id)
            .await
            .unwrap()
            .is_some()
    }

    async fn post(
        &self,
        parts: Vec<MessagePart>,
        key: Option<&str>,
    ) -> Result<jian_store::Posted, StoreError> {
        let new = NewMessage {
            parts: MessageParts::new(parts).unwrap(),
            reply_to: None,
            client_key: key.map(str::to_owned),
        };
        let posted = self
            .test
            .db
            .post_message(&self.side.ctx, &self.thread, new)
            .await;
        posted.map(Option::unwrap)
    }
}

#[tokio::test]
async fn a_file_is_seen_by_an_agent_only_once_it_is_sent() {
    let w = world().await;
    let (db, ctx) = (&w.test.db, &w.side.ctx);
    let file = w.add("../../shot.png", PNG).await;
    assert_eq!(
        (file.name.as_str(), file.kind),
        ("shot.png", FileKind::Image)
    );
    assert_eq!(file.mime, "image/png");
    assert!(w.reads(&file.id).await);
    // Not sent, an agent does not see it.
    let image = || db.attached_image(ctx, &w.thread, file.id.as_str());
    assert_eq!(image().await.unwrap(), None);
    let ids = [file.id.to_string()];

    let parts = db.attached_parts(ctx, &w.thread, &ids).await;
    let sent = w.post(parts.unwrap(), Some("k")).await.unwrap();
    assert_eq!(sent.message.parts, vec![file.part()]);
    assert!(w.reads(&file.id).await);
    assert!(
        matches!(image().await.unwrap(), Some(AttachedImage::Image(mime, _)) if mime == "image/png")
    );
    // Sent again with its key it is the one message; in another it cannot be, nor be taken back.
    let again = w.post(vec![file.part()], Some("k")).await.unwrap();
    assert!(!again.created);
    assert!(w.post(vec![file.part()], None).await.is_err());
    let dropped = db.drop_attachment(ctx, &w.thread, &file.id).await;
    assert!(!dropped.unwrap());
    // A refused message left nothing behind.
    let page = db.list_messages(ctx, &w.thread, jian_store::Window::Latest, 10);
    assert_eq!(page.await.unwrap().unwrap().items.len(), 1);

    // The other tenant has none of it.
    let read = db.read_attachment(&w.other.ctx, &w.thread, &file.id);
    assert!(read.await.unwrap().is_none());
    let add = db.add_attachment(&w.other.ctx, &w.thread, "x", None, b"x");
    assert!(add.await.unwrap().is_none());
    w.test.stop().await;
}

#[tokio::test]
async fn a_message_written_again_keeps_its_files_and_one_deleted_takes_them_along() {
    let w = world().await;
    let (db, ctx) = (&w.test.db, &w.side.ctx);
    let file = w.add("notes.md", b"# notes").await;
    let parts = vec![MessagePart::Text("see".to_owned()), file.part()];
    let sent = w.post(parts, None).await.unwrap().message;
    let text = db.attached_text(ctx, &w.thread, file.id.as_str()).await;
    assert_eq!(text.unwrap().as_deref(), Some("# notes"));
    // Looked for as what it is not, it is not there.
    let image = db.attached_image(ctx, &w.thread, file.id.as_str()).await;
    assert_eq!(image.unwrap(), None);

    let words = MessageParts::text("look").unwrap();
    let edited = db.edit_message(ctx, &w.thread, &sent.id, &words);
    let edited = edited.await.unwrap().unwrap();
    assert_eq!(
        edited.parts,
        vec![MessagePart::Text("look".to_owned()), file.part()]
    );
    let page = db.history_page(ctx, &w.thread, 0, None, 10).await.unwrap();
    let line = format!(
        "look\n\n[file {}: notes.md, application/octet-stream, 7 bytes]",
        file.id
    );
    assert_eq!(page[0].text, line);

    let before = db.disk_bytes(ctx).await.unwrap();
    let gone = db.delete_message(ctx, &w.thread, &sent.id).await;
    assert!(gone.unwrap().unwrap().parts.is_empty());
    assert!(!w.reads(&file.id).await);
    assert!(db.disk_bytes(ctx).await.unwrap() <= before - 7);
    w.test.stop().await;
}

#[tokio::test]
async fn a_file_over_a_limit_is_refused_and_one_not_sent_may_be_taken_back() {
    let w = world().await;
    let (db, ctx) = (&w.test.db, &w.side.ctx);
    let add = async |bytes: Vec<u8>| {
        db.add_attachment(ctx, &w.thread, "a.bin", None, &bytes)
            .await
    };
    let most = usize::try_from(MAX_ATTACHMENT_BYTES).unwrap();
    let big = add(vec![0; most + 1]).await;
    assert!(matches!(big, Err(StoreError::FileTooLarge { .. })));
    let file = w.add("a.bin", &[0; 1000]).await;
    assert_eq!(file.kind, FileKind::Other);
    let dropped = || db.drop_attachment(ctx, &w.thread, &file.id);
    assert!(dropped().await.unwrap() && !dropped().await.unwrap());
    assert!(!w.reads(&file.id).await);
    let many: Vec<String> = (0..11).map(|n| format!("att_{n}")).collect();
    let many = db.attached_parts(ctx, &w.thread, &many).await;
    assert!(matches!(many, Err(StoreError::InvalidWorkspace(_))));

    // More than a model is sent, and it is still kept.
    let mut large = PNG.to_vec();
    large.resize(4_000_000, 1);
    let large = w.add("large.png", &large).await;
    w.post(vec![large.part()], None).await.unwrap();
    let image = db.attached_image(ctx, &w.thread, large.id.as_str()).await;
    assert_eq!(image.unwrap(), Some(AttachedImage::TooLarge));

    // One nobody sent is swept after a day, when another comes; one that was sent is not.
    let old = w.add("old.txt", b"old").await;
    let schema = ctx.id().schema_name();
    let raw = sqlx::PgPool::connect(w.test.url.expose()).await.unwrap();
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE {schema}.attachments SET created_at = now() - interval '2 days'"
    )))
    .execute(&raw)
    .await
    .unwrap();
    w.add("new.txt", b"new").await;
    assert!(!w.reads(&old.id).await && w.reads(&large.id).await);

    let quotas = Quotas {
        disk_bytes: Some(db.disk_bytes(ctx).await.unwrap() + 10),
        ..Quotas::default()
    };
    db.set_quotas(ctx, &quotas).await.unwrap();
    let over = add(vec![0; 1000]).await;
    assert!(matches!(over, Err(StoreError::QuotaExceeded(_))));
    w.test.stop().await;
}

#[tokio::test]
async fn a_file_sent_to_one_thread_cannot_be_attached_in_another() {
    let w = world().await;
    let (db, ctx) = (&w.test.db, &w.side.ctx);
    let file = w.add("notes.md", b"# notes").await;
    let agent = db
        .create_agent(
            ctx,
            &NewAgent {
                name: "plum".to_owned(),
                description: String::new(),
                role: None,
                instructions: String::new(),
                avatar: None,
            },
        )
        .await
        .unwrap()
        .id;
    let other = NewThread {
        kind: ThreadKind::Dm,
        title: None,
        agents: vec![agent],
    };
    let other = db.create_thread(ctx, &other).await.unwrap().unwrap().id;
    let new = NewMessage {
        parts: MessageParts::new(vec![file.part()]).unwrap(),
        reply_to: None,
        client_key: None,
    };
    assert!(db.post_message(ctx, &other, new).await.is_err());
    // Nothing of it reached the other thread, and it is still waiting in its own.
    let page = db
        .list_messages(ctx, &other, Window::Latest, 10)
        .await
        .unwrap()
        .unwrap();
    assert!(page.items.is_empty());
    assert!(
        db.read_attachment(ctx, &other, &file.id)
            .await
            .unwrap()
            .is_none()
    );
    let sent = w.post(vec![file.part()], None).await.unwrap();
    assert_eq!(sent.message.parts.len(), 1);
}
