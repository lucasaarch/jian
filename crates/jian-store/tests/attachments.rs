//! Files attached to messages, against a real Postgres: whose they are before and after they are
//! sent, that one is in one message only, and that they go with it.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use jian_core::{FileKind, MessagePart, MessageParts, ThreadKind, Visibility};
use jian_store::{
    AttachedImage, Attachment, AttachmentId, MAX_ATTACHMENT_BYTES, NewAgent, NewMessage, NewThread,
    Quotas, StoreError, ThreadId, Viewer,
};
use jian_testkit::{Side, TestDb, TwoTenants};

const SCRATCH: &str = env!("CARGO_TARGET_TMPDIR");
const PNG: &[u8] = b"\x89PNG\r\n\x1a\nimage";

struct World {
    test: TestDb,
    side: Side,
    other: Side,
    admin: Viewer,
    peer: Viewer,
    thread: ThreadId,
}

/// A thread of the admin and a peer with an agent.
async fn world() -> World {
    let test = TestDb::start(SCRATCH).await;
    let two = TwoTenants::seed(&test.db).await;
    let (side, other) = (two.a, two.b);
    let admin = Viewer {
        account: side.admin.account_id.clone(),
        admin: true,
    };
    let peer = Viewer {
        account: side.peer.account_id.clone(),
        admin: false,
    };
    let agent = NewAgent {
        name: "pear".to_owned(),
        description: String::new(),
        role: None,
        instructions: String::new(),
        avatar: None,
        visibility: Visibility::Workspace,
        viewers: Vec::new(),
    };
    let agent = test.db.create_agent(&side.ctx, &admin, &agent).await;
    let new = NewThread {
        kind: ThreadKind::Group,
        title: None,
        members: vec![peer.account.clone()],
        agents: vec![agent.unwrap().id],
    };
    let thread = test.db.create_thread(&side.ctx, &admin, &new).await;
    let thread = thread.unwrap().unwrap().id;
    World {
        test,
        side,
        other,
        admin,
        peer,
        thread,
    }
}

impl World {
    async fn add(&self, by: &Viewer, name: &str, bytes: &[u8]) -> Attachment {
        self.test
            .db
            .add_attachment(&self.side.ctx, by, &self.thread, name, None, bytes)
            .await
            .unwrap()
            .unwrap()
    }

    async fn reads(&self, by: &Viewer, id: &AttachmentId) -> bool {
        let db = &self.test.db;
        db.read_attachment(&self.side.ctx, by, &self.thread, id)
            .await
            .unwrap()
            .is_some()
    }

    async fn post(
        &self,
        by: &Viewer,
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
            .post_message(&self.side.ctx, by, &self.thread, new)
            .await;
        posted.map(Option::unwrap)
    }
}

#[tokio::test]
async fn a_file_is_its_senders_until_it_is_sent_and_then_the_threads() {
    let w = world().await;
    let (db, ctx) = (&w.test.db, &w.side.ctx);
    let file = w.add(&w.admin, "../../shot.png", PNG).await;
    assert_eq!(
        (file.name.as_str(), file.kind),
        ("shot.png", FileKind::Image)
    );
    assert_eq!(file.mime, "image/png");
    assert!(w.reads(&w.admin, &file.id).await && !w.reads(&w.peer, &file.id).await);
    // Not sent, an agent does not see it, and nobody else sends it or takes it back.
    let image = || db.attached_image(ctx, &w.thread, file.id.as_str());
    assert_eq!(image().await.unwrap(), None);
    let ids = [file.id.to_string()];
    let theirs = db.attached_parts(ctx, &w.peer, &w.thread, &ids).await;
    assert!(matches!(theirs, Err(StoreError::InvalidWorkspace(_))));
    assert!(w.post(&w.peer, vec![file.part()], None).await.is_err());
    let dropped = db.drop_attachment(ctx, &w.peer, &w.thread, &file.id).await;
    assert!(!dropped.unwrap());

    let parts = db.attached_parts(ctx, &w.admin, &w.thread, &ids).await;
    let sent = w.post(&w.admin, parts.unwrap(), Some("k")).await.unwrap();
    assert_eq!(sent.message.parts, vec![file.part()]);
    assert!(w.reads(&w.peer, &file.id).await);
    assert!(
        matches!(image().await.unwrap(), Some(AttachedImage::Image(mime, _)) if mime == "image/png")
    );
    // Sent again with its key it is the one message; in another it cannot be, nor be taken back.
    let again = w
        .post(&w.admin, vec![file.part()], Some("k"))
        .await
        .unwrap();
    assert!(!again.created);
    assert!(w.post(&w.admin, vec![file.part()], None).await.is_err());
    let dropped = db.drop_attachment(ctx, &w.admin, &w.thread, &file.id).await;
    assert!(!dropped.unwrap());
    // A refused message left nothing behind.
    let page = db.list_messages(ctx, &w.admin, &w.thread, jian_store::Window::Latest, 10);
    assert_eq!(page.await.unwrap().unwrap().items.len(), 1);

    // The other tenant has none of it.
    let stranger = Viewer {
        account: w.other.admin.account_id.clone(),
        admin: true,
    };
    let read = db.read_attachment(&w.other.ctx, &stranger, &w.thread, &file.id);
    assert!(read.await.unwrap().is_none());
    let add = db.add_attachment(&w.other.ctx, &stranger, &w.thread, "x", None, b"x");
    assert!(add.await.unwrap().is_none());
    w.test.stop().await;
}

#[tokio::test]
async fn a_message_written_again_keeps_its_files_and_one_deleted_takes_them_along() {
    let w = world().await;
    let (db, ctx) = (&w.test.db, &w.side.ctx);
    let file = w.add(&w.admin, "notes.md", b"# notes").await;
    let parts = vec![MessagePart::Text("see".to_owned()), file.part()];
    let sent = w.post(&w.admin, parts, None).await.unwrap().message;
    let text = db.attached_text(ctx, &w.thread, file.id.as_str()).await;
    assert_eq!(text.unwrap().as_deref(), Some("# notes"));
    // Looked for as what it is not, it is not there.
    let image = db.attached_image(ctx, &w.thread, file.id.as_str()).await;
    assert_eq!(image.unwrap(), None);

    let words = MessageParts::text("look").unwrap();
    let edited = db.edit_message(ctx, &w.admin, &w.thread, &sent.id, &words);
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
    let gone = db.delete_message(ctx, &w.admin, &w.thread, &sent.id).await;
    assert!(gone.unwrap().unwrap().parts.is_empty());
    assert!(!w.reads(&w.admin, &file.id).await);
    assert!(db.disk_bytes(ctx).await.unwrap() <= before - 7);
    w.test.stop().await;
}

#[tokio::test]
async fn a_file_over_a_limit_is_refused_and_one_not_sent_may_be_taken_back() {
    let w = world().await;
    let (db, ctx) = (&w.test.db, &w.side.ctx);
    let add = async |bytes: Vec<u8>| {
        db.add_attachment(ctx, &w.admin, &w.thread, "a.bin", None, &bytes)
            .await
    };
    let most = usize::try_from(MAX_ATTACHMENT_BYTES).unwrap();
    let big = add(vec![0; most + 1]).await;
    assert!(matches!(big, Err(StoreError::FileTooLarge { .. })));
    let file = w.add(&w.admin, "a.bin", &[0; 1000]).await;
    assert_eq!(file.kind, FileKind::Other);
    let dropped = || db.drop_attachment(ctx, &w.admin, &w.thread, &file.id);
    assert!(dropped().await.unwrap() && !dropped().await.unwrap());
    assert!(!w.reads(&w.admin, &file.id).await);
    let many: Vec<String> = (0..11).map(|n| format!("att_{n}")).collect();
    let many = db.attached_parts(ctx, &w.admin, &w.thread, &many).await;
    assert!(matches!(many, Err(StoreError::InvalidWorkspace(_))));

    // More than a model is sent, and it is still kept.
    let mut large = PNG.to_vec();
    large.resize(4_000_000, 1);
    let large = w.add(&w.admin, "large.png", &large).await;
    w.post(&w.admin, vec![large.part()], None).await.unwrap();
    let image = db.attached_image(ctx, &w.thread, large.id.as_str()).await;
    assert_eq!(image.unwrap(), Some(AttachedImage::TooLarge));

    // One nobody sent is swept after a day, when another comes; one that was sent is not.
    let old = w.add(&w.admin, "old.txt", b"old").await;
    let schema = ctx.id().schema_name();
    let raw = sqlx::PgPool::connect(w.test.url.expose()).await.unwrap();
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE {schema}.attachments SET created_at = now() - interval '2 days'"
    )))
    .execute(&raw)
    .await
    .unwrap();
    w.add(&w.admin, "new.txt", b"new").await;
    assert!(!w.reads(&w.admin, &old.id).await && w.reads(&w.admin, &large.id).await);

    let quotas = Quotas {
        disk_bytes: Some(db.disk_bytes(ctx).await.unwrap() + 10),
        ..Quotas::default()
    };
    db.set_quotas(ctx, &quotas).await.unwrap();
    let over = add(vec![0; 1000]).await;
    assert!(matches!(over, Err(StoreError::QuotaExceeded(_))));
    w.test.stop().await;
}
