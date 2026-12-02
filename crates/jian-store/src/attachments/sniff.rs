//! What an attached file's bytes say it is.

use crate::projects::files::mime_of;
use jian_core::FileKind;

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
pub(super) fn read_as(bytes: &[u8], said: Option<&str>) -> (FileKind, String) {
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
