//! Fitting a capture to the worker channel. A full Retina frame is never sent: the first try is
//! already 1600 px wide at quality 42, and smaller tries follow only while still over budget.

use std::time::Duration;

use base64::Engine;
use jpeg_encoder::{ColorType, Encoder};

/// Pixels in rows of RGBA, alpha ignored, `width * 4` bytes a row.
pub struct Frame {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

pub struct Jpeg {
    pub width: u32,
    pub height: u32,
    pub bytes: Vec<u8>,
}

impl Jpeg {
    pub fn base64(&self) -> String {
        base64::engine::general_purpose::STANDARD.encode(&self.bytes)
    }
}

/// The worker's budget for one screenshot, in bytes of JPEG, before base64.
pub const DEFAULT_MAX_BYTES: usize = 280_000;

/// Widest first, in pixels, with the JPEG quality each width is tried at.
const TRIES: [(u32, u8); 3] = [(1600, 42), (1440, 38), (1280, 34)];

/// `scale` draws the capture at most that wide; the smallest try is sent even over budget.
pub fn fit(
    max_bytes: usize,
    mut scale: impl FnMut(u32) -> Result<Frame, String>,
) -> Result<Jpeg, String> {
    let mut last = None;
    for (width, quality) in TRIES {
        let jpeg = encode(&scale(width)?, quality)?;
        if jpeg.bytes.len() <= max_bytes {
            return Ok(jpeg);
        }
        last = Some(jpeg);
    }
    last.ok_or_else(|| "Screenshot produced no image data.".into())
}

/// The longest a screenshot waits for the screen to stop moving, whatever the worker asks.
pub const SETTLE_MAX: Duration = Duration::from_millis(600);
/// Between two looks at a screen that is settling, unless one capture takes longer.
const SETTLE_EVERY: Duration = Duration::from_millis(50);
/// Two captures are compared drawn this wide: cheap, and still changed by a menu, a window or a
/// page that is still moving.
pub const THUMB_WIDTH: u32 = 128;

/// Captures until two captures in a row look the same, and answers the last one with how long
/// it waited after the first. No capture starts that would end past `limit` (at most
/// [`SETTLE_MAX`]), so a screen that never stops moving is answered as it was then; a zero
/// `limit` answers the first capture without comparing anything.
///
/// `thumb` draws a capture small for the comparison. `elapsed` reads a clock that `pause`
/// moves, so a test needs no real waiting.
pub fn settle<C>(
    limit: Duration,
    mut capture: impl FnMut() -> Result<C, String>,
    mut thumb: impl FnMut(&C) -> Result<Vec<u8>, String>,
    elapsed: impl Fn() -> Duration,
    mut pause: impl FnMut(Duration),
) -> Result<(C, Duration), String> {
    let limit = limit.min(SETTLE_MAX);
    let start = elapsed();
    let mut last = capture()?;
    let first = elapsed();
    if limit.is_zero() {
        return Ok((last, Duration::ZERO));
    }
    let mut cost = first.saturating_sub(start);
    let mut seen = thumb(&last)?;
    loop {
        let every = cost.max(SETTLE_EVERY);
        if elapsed().saturating_sub(start) + every + cost > limit {
            return Ok((last, elapsed().saturating_sub(first)));
        }
        pause(every);
        let began = elapsed();
        last = capture()?;
        cost = elapsed().saturating_sub(began);
        let next = thumb(&last)?;
        if next == seen {
            return Ok((last, elapsed().saturating_sub(first)));
        }
        seen = next;
    }
}

fn encode(frame: &Frame, quality: u8) -> Result<Jpeg, String> {
    let width = u16::try_from(frame.width).map_err(|_| "Screenshot is too wide.")?;
    let height = u16::try_from(frame.height).map_err(|_| "Screenshot is too tall.")?;
    let mut bytes = Vec::with_capacity(DEFAULT_MAX_BYTES);
    Encoder::new(&mut bytes, quality)
        .encode(&frame.rgba, width, height, ColorType::Rgba)
        .map_err(|error| format!("Could not encode the screenshot: {error}"))?;
    Ok(Jpeg {
        width: frame.width,
        height: frame.height,
        bytes,
    })
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;

    fn noise(width: u32) -> Frame {
        let height = width * 9 / 16;
        let mut seed = 7u32;
        let rgba = (0..width * height * 4)
            .map(|_| {
                seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                (seed >> 16) as u8
            })
            .collect();
        Frame {
            width,
            height,
            rgba,
        }
    }

    #[test]
    fn steps_down_while_over_budget_and_sends_the_smallest() {
        let mut asked = Vec::new();
        let jpeg = fit(1_000, |width| {
            asked.push(width);
            Ok(noise(width))
        })
        .unwrap();
        assert_eq!(asked, [1600, 1440, 1280]);
        assert_eq!(jpeg.width, 1280);

        // Within budget, the first size is sent and no other is tried.
        let mut asked = Vec::new();
        let jpeg = fit(DEFAULT_MAX_BYTES, |width| {
            asked.push(width);
            Ok(Frame {
                width,
                height: 10,
                rgba: vec![128; (width * 10 * 4) as usize],
            })
        })
        .unwrap();
        assert_eq!(asked, [1600]);
        assert_eq!((jpeg.width, jpeg.height), (1600, 10));
        assert!(jpeg.bytes.starts_with(&[0xFF, 0xD8]));
    }

    /// What one capture costs on the clock of [`settle_on`].
    const CAPTURE: Duration = Duration::from_millis(10);

    /// Settles a screen whose `n`th capture shows `frames(n)`, on a clock that only captures
    /// and pauses move. Answers the frame, the wait, the captures taken and the clock at the end.
    fn settle_on(
        limit: Duration,
        frames: impl Fn(usize) -> u32,
    ) -> (u32, Duration, usize, Duration) {
        let clock = Cell::new(Duration::ZERO);
        let captures = Cell::new(0);
        let (frame, waited) = settle(
            limit,
            || {
                let taken = captures.get();
                captures.set(taken + 1);
                clock.set(clock.get() + CAPTURE);
                Ok(frames(taken))
            },
            |frame| Ok(frame.to_le_bytes().to_vec()),
            || clock.get(),
            |pause| clock.set(clock.get() + pause),
        )
        .unwrap();
        (frame, waited, captures.get(), clock.get())
    }

    #[test]
    fn the_screenshot_waits_until_two_frames_in_a_row_match() {
        let (frame, waited, captures, _) = settle_on(SETTLE_MAX, |taken| [1, 2, 3][taken.min(2)]);
        assert_eq!((frame, captures), (3, 4));
        assert_eq!(waited, Duration::from_millis(180));
    }

    #[test]
    fn the_wait_never_passes_the_settle_limit() {
        let moving = |taken| u32::try_from(taken).unwrap();
        // Asked for longer than it ever waits.
        let (frame, waited, captures, clock) = settle_on(Duration::from_secs(5), moving);
        assert!(clock <= SETTLE_MAX, "{clock:?}");
        assert!(
            clock + SETTLE_EVERY + CAPTURE > SETTLE_MAX,
            "it stopped early: {clock:?}"
        );
        assert_eq!(
            frame as usize,
            captures - 1,
            "the last capture is the one answered"
        );
        assert_eq!(waited + CAPTURE, clock);

        let limit = Duration::from_millis(200);
        let (_, _, _, clock) = settle_on(limit, moving);
        assert!(clock <= limit, "{clock:?}");
    }

    #[test]
    fn a_zero_settle_captures_at_once() {
        let (frame, waited, captures, clock) = settle_on(Duration::ZERO, |_| 7);
        assert_eq!(
            (frame, waited, captures, clock),
            (7, Duration::ZERO, 1, CAPTURE)
        );
    }
}
