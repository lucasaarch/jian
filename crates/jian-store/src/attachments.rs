//! The files people attach to the messages of a thread.
//!
//! The bytes live in the [`BlobStore`](crate::BlobStore), as a project's files do; the row says what
//! they are. A file is sent first, in no message, and becomes part of one when that is posted: from
//! then on whoever sees the thread sees it, and before only who sent it. One left in no message for
//! a day is swept when another comes. Deleting the message deletes its files.
//!
//! What a file is ([`FileKind`]) is read from its bytes and not from what the sender called it, so a
//! model is never sent something else as an image.

use base64::Engine as _;
use jian_core::{FileKind, MessagePart};
use sqlx::AssertSqlSafe;

use crate::blobs::BlobKey;
use crate::messages::MessageId;
use crate::project_files::{mime_of, name_of, sha256_hex};
use crate::threads::ThreadId;
use crate::tokens::{AccountId, random_id, subject_id};
use crate::{Database, StoreError, TenantCtx, Viewer};

subject_id! {
    /// A file attached to a message.
    AttachmentId,
}

/// The most bytes one attached file may have.
pub const MAX_ATTACHMENT_BYTES: u64 = 25 * 1024 * 1024;
/// The most files one message has.
pub const MAX_MESSAGE_FILES: usize = 10;
/// The most files one person may have waiting in a thread for the message they are for.
const MAX_UNSENT: i64 = 40;
/// The largest image a model is sent. Providers refuse one over 5 MB in base64.
const MAX_IMAGE_BYTES: i64 = 3_750_000;
const UNSENT_FOR: &str = "interval '1 day'";
const NOT_THERE: StoreError = StoreError::InvalidWorkspace("an attached file is not there");

/// A file attached to a message, without its bytes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Attachment {
    /// Its id.
    pub id: AttachmentId,
    /// The label it was given.
    pub name: String,
    /// How many bytes it has.
    pub size_bytes: u64,
    /// Its media type.
    pub mime: String,
    /// What its bytes are.
    pub kind: FileKind,
}

impl Attachment {
    /// The part of a message it is.
    #[must_use]
    pub fn part(&self) -> MessagePart {
        MessagePart::File {
            id: self.id.to_string(),
            name: self.name.clone(),
            mime: self.mime.clone(),
            size: self.size_bytes,
            kind: self.kind,
        }
    }
}

/// An image a model may be sent, or why it is not.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AttachedImage {
    /// Its media type, and its bytes in base64.
    Image(String, String),
    /// It is larger than providers take.
    TooLarge,
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    name: String,
    size_bytes: i64,
    mime: String,
    kind: String,
    storage_key: String,
}

impl Row {
    fn split(self) -> (Attachment, String) {
        let file = Attachment {
            id: AttachmentId::new(self.id),
            name: self.name,
            size_bytes: u64::try_from(self.size_bytes).unwrap_or(0),
            mime: self.mime,
            kind: FileKind::parse(&self.kind),
        };
        (file, self.storage_key)
    }
}

const COLUMNS: &str = "id, name, size_bytes, mime, kind, storage_key";

/// What an image's first bytes say it is, of the four kinds models read.
fn image_type(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, ..] => Some("image/png"),
        [0xFF, 0xD8, 0xFF, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => Some("image/gif"),
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => Some("image/webp"),
        _ => None,
    }
}

/// What the bytes are, and the type they are kept as.
fn read_as(bytes: &[u8], said: Option<&str>) -> (FileKind, String) {
    if let Some(mime) = image_type(bytes) {
        return (FileKind::Image, mime.to_owned());
    }
    let mime = mime_of(said);
    // Said to be an image and not one of those: a label that nothing should act on.
    let mime = if mime.starts_with("image/") && mime != "image/svg+xml" {
        mime_of(None)
    } else {
        mime
    };
    let text = !bytes.contains(&0) && std::str::from_utf8(bytes).is_ok();
    (
        if text {
            FileKind::Text
        } else {
            FileKind::Other
        },
        mime,
    )
}

impl Database {
    /// Keeps a file for a message of `thread` that is not sent yet. `None` when the viewer does not
    /// see the thread; [`StoreError::Denied`] when they are not in it.
    pub async fn add_attachment(
        &self,
        ctx: &TenantCtx,
        viewer: &Viewer,
        thread: &ThreadId,
        name: &str,
        mime: Option<&str>,
        bytes: &[u8],
    ) -> Result<Option<Attachment>, StoreError> {
        const ACTION: &str = "attach a file";
        match self.thread_access(ctx, viewer, thread).await? {
            None => return Ok(None),
            Some((_, false)) => {
                return Err(StoreError::Denied("only people in a thread attach files"));
            }
            Some((_, true)) => {}
        }
        let name = name_of(name)?;
        let size = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
        if size > MAX_ATTACHMENT_BYTES {
            return Err(StoreError::FileTooLarge {
                max: MAX_ATTACHMENT_BYTES,
            });
        }
        self.sweep_unsent(ctx).await?;
        let blobs = self.blob_store()?;
        self.check_disk_room(ctx, size).await?;
        let (kind, mime) = read_as(bytes, mime);
        let sha256 = sha256_hex(bytes).await?;
        let key = BlobKey::generate()?;
        let mut tx = self.begin(ctx).await?;
        // Counted and added under the thread's row, so two at the limit do not both get in.
        sqlx::query("SELECT 1 FROM threads WHERE id = $1 FOR UPDATE")
            .bind(thread.as_str())
            .execute(&mut *tx)
            .await
            .map_err(StoreError::query(ACTION))?;
        let waiting: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM attachments \
             WHERE thread_id = $1 AND uploaded_by = $2 AND message_id IS NULL",
        )
        .bind(thread.as_str())
        .bind(viewer.account.as_str())
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        if waiting >= MAX_UNSENT {
            return Err(StoreError::InvalidWorkspace(
                "too many files wait to be sent in this conversation",
            ));
        }
        blobs.put(ctx.id(), &key, bytes).await?;
        let inserted = sqlx::query_as::<_, Row>(AssertSqlSafe(format!(
            "INSERT INTO attachments (id, thread_id, name, size_bytes, mime, kind, sha256, \
                uploaded_by, storage_key) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) \
             RETURNING {COLUMNS}"
        )))
        .bind(random_id("att_")?)
        .bind(thread.as_str())
        .bind(&name)
        .bind(i64::try_from(size).unwrap_or(i64::MAX))
        .bind(&mime)
        .bind(kind.as_str())
        .bind(&sha256)
        .bind(viewer.account.as_str())
        .bind(key.as_str())
        .fetch_one(&mut *tx)
        .await;
        let committed = match inserted {
            Ok(row) => tx.commit().await.map(|()| row),
            Err(error) => Err(error),
        };
        match committed {
            Ok(row) => Ok(Some(row.split().0)),
            Err(error) => {
                self.drop_blobs(ctx, &[key.as_str().to_owned()]).await;
                Err(StoreError::query(ACTION)(error))
            }
        }
    }

    /// A file of a thread and its bytes. `None` when the viewer does not see the thread, or the
    /// file is not in it, or it was not sent yet and is not theirs.
    pub async fn read_attachment(
        &self,
        ctx: &TenantCtx,
        viewer: &Viewer,
        thread: &ThreadId,
        id: &AttachmentId,
    ) -> Result<Option<(Attachment, Vec<u8>)>, StoreError> {
        if self.thread_access(ctx, viewer, thread).await?.is_none() {
            return Ok(None);
        }
        let mut tx = self.begin(ctx).await?;
        let row: Option<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM attachments WHERE id = $1 AND thread_id = $2 \
               AND (message_id IS NOT NULL OR uploaded_by = $3)"
        )))
        .bind(id.as_str())
        .bind(thread.as_str())
        .bind(viewer.account.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read an attached file"))?;
        drop(tx);
        let Some((file, key)) = row.map(Row::split) else {
            return Ok(None);
        };
        let key = BlobKey::parse(&key)?;
        let bytes = self.blob_store()?.get(ctx.id(), &key).await?;
        Ok(Some((file, bytes)))
    }

    /// Takes back a file the viewer has not sent yet. Whether there was one.
    pub async fn drop_attachment(
        &self,
        ctx: &TenantCtx,
        viewer: &Viewer,
        thread: &ThreadId,
        id: &AttachmentId,
    ) -> Result<bool, StoreError> {
        const ACTION: &str = "take back an attached file";
        let mut tx = self.begin(ctx).await?;
        let key: Option<String> = sqlx::query_scalar(
            "DELETE FROM attachments WHERE id = $1 AND thread_id = $2 AND uploaded_by = $3 \
               AND message_id IS NULL RETURNING storage_key",
        )
        .bind(id.as_str())
        .bind(thread.as_str())
        .bind(viewer.account.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        let Some(key) = key else { return Ok(false) };
        self.drop_blobs(ctx, &[key]).await;
        Ok(true)
    }

    /// The parts that the files `ids` are of a message, in that order. Only files the viewer sent
    /// to this thread; whether another message has one already is seen when this one is written.
    pub async fn attached_parts(
        &self,
        ctx: &TenantCtx,
        viewer: &Viewer,
        thread: &ThreadId,
        ids: &[String],
    ) -> Result<Vec<MessagePart>, StoreError> {
        if ids.len() > MAX_MESSAGE_FILES {
            return Err(StoreError::InvalidWorkspace(
                "a message has at most 10 files",
            ));
        }
        let mut tx = self.begin(ctx).await?;
        let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM attachments \
             WHERE id = ANY($1) AND thread_id = $2 AND uploaded_by = $3"
        )))
        .bind(ids)
        .bind(thread.as_str())
        .bind(viewer.account.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("read the attached files"))?;
        let files: Vec<Attachment> = rows.into_iter().map(|row| row.split().0).collect();
        ids.iter()
            .map(|id| {
                files
                    .iter()
                    .find(|file| file.id.as_str() == id)
                    .map(Attachment::part)
                    .ok_or(NOT_THERE)
            })
            .collect()
    }

    /// What an image of `thread` is sent to a model as; `None` when there is no such image. For the
    /// run of an agent, which reads its own thread and nothing else.
    pub async fn attached_image(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        id: &str,
    ) -> Result<Option<AttachedImage>, StoreError> {
        let Some((file, key)) = self.sent(ctx, thread, id, FileKind::Image).await? else {
            return Ok(None);
        };
        if i64::try_from(file.size_bytes).unwrap_or(i64::MAX) > MAX_IMAGE_BYTES {
            return Ok(Some(AttachedImage::TooLarge));
        }
        let bytes = self.blob_store()?.get(ctx.id(), &key).await?;
        let data = base64::engine::general_purpose::STANDARD.encode(bytes);
        Ok(Some(AttachedImage::Image(file.mime, data)))
    }

    /// The text of a text file of `thread`; `None` when there is no such file. For the run of an
    /// agent, as [`attached_image`](Self::attached_image) is.
    pub async fn attached_text(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        id: &str,
    ) -> Result<Option<String>, StoreError> {
        let Some((_, key)) = self.sent(ctx, thread, id, FileKind::Text).await? else {
            return Ok(None);
        };
        let bytes = self.blob_store()?.get(ctx.id(), &key).await?;
        Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
    }

    async fn sent(
        &self,
        ctx: &TenantCtx,
        thread: &ThreadId,
        id: &str,
        kind: FileKind,
    ) -> Result<Option<(Attachment, BlobKey)>, StoreError> {
        let mut tx = self.begin(ctx).await?;
        let row: Option<Row> = sqlx::query_as(AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM attachments \
             WHERE id = $1 AND thread_id = $2 AND kind = $3 AND message_id IS NOT NULL"
        )))
        .bind(id)
        .bind(thread.as_str())
        .bind(kind.as_str())
        .fetch_optional(&mut *tx)
        .await
        .map_err(StoreError::query("read an attached file"))?;
        let Some((file, key)) = row.map(Row::split) else {
            return Ok(None);
        };
        Ok(Some((file, BlobKey::parse(&key)?)))
    }

    /// Takes away the files nobody sent for a day.
    async fn sweep_unsent(&self, ctx: &TenantCtx) -> Result<(), StoreError> {
        const ACTION: &str = "sweep the files nobody sent";
        let mut tx = self.begin(ctx).await?;
        let keys: Vec<String> = sqlx::query_scalar(AssertSqlSafe(format!(
            "DELETE FROM attachments \
             WHERE message_id IS NULL AND created_at < now() - {UNSENT_FOR} RETURNING storage_key"
        )))
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query(ACTION))?;
        tx.commit().await.map_err(StoreError::query(ACTION))?;
        self.drop_blobs(ctx, &keys).await;
        Ok(())
    }
}

/// Makes the files in `parts` those of a message just written by `author`. One that is already in
/// another, or is somebody else's, or was swept, refuses the message.
pub(crate) async fn claim(
    tx: &mut sqlx::PgConnection,
    thread: &ThreadId,
    author: Option<&AccountId>,
    message: &MessageId,
    parts: &[MessagePart],
) -> Result<(), StoreError> {
    let ids: Vec<&str> = parts
        .iter()
        .filter_map(|part| match part {
            MessagePart::File { id, .. } => Some(id.as_str()),
            _ => None,
        })
        .collect();
    if ids.is_empty() {
        return Ok(());
    }
    let claimed = sqlx::query(
        "UPDATE attachments SET message_id = $1 WHERE id = ANY($2) AND thread_id = $3 \
           AND uploaded_by = $4 AND message_id IS NULL",
    )
    .bind(message.as_str())
    .bind(&ids)
    .bind(thread.as_str())
    .bind(author.map(AccountId::as_str))
    .execute(&mut *tx)
    .await
    .map_err(StoreError::query("attach the files of a message"))?;
    if claimed.rows_affected() == ids.len() as u64 {
        Ok(())
    } else {
        Err(NOT_THERE)
    }
}

/// Deletes the rows of a message's files. The keys of their bytes, to drop once that is committed.
pub(crate) async fn forget(
    tx: &mut sqlx::PgConnection,
    message: &MessageId,
) -> Result<Vec<String>, StoreError> {
    sqlx::query_scalar("DELETE FROM attachments WHERE message_id = $1 RETURNING storage_key")
        .bind(message.as_str())
        .fetch_all(&mut *tx)
        .await
        .map_err(StoreError::query("delete the files of a message"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_what_its_bytes_are() {
        let kind = |bytes: &[u8], said| read_as(bytes, Some(said));
        let png = b"\x89PNG\r\n\x1a\nrest";
        assert_eq!(
            kind(png, "text/html"),
            (FileKind::Image, "image/png".to_owned())
        );
        assert_eq!(kind(b"GIF89a..", "x/y").1, "image/gif");
        assert_eq!(kind(b"RIFF....WEBPVP8 ", "x/y").1, "image/webp");
        assert_eq!(kind(b"\xff\xd8\xff\xe0", "x/y").1, "image/jpeg");
        let claimed = kind(b"<script>", "image/png");
        assert_eq!(
            claimed,
            (FileKind::Text, "application/octet-stream".to_owned())
        );
        assert_eq!(kind(b"a,b\n1,2", "text/csv").0, FileKind::Text);
        assert_eq!(kind(b"%PDF\0\xff", "application/pdf").0, FileKind::Other);
    }
}
