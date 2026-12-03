//! A screen for the helper's tests: 100×50 points read at 200×100 pixels, whose captures are one
//! shade each, taken in turn from a list whose last shade stays. Input does nothing.

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::time::Duration;

use crate::cursor::Look;
use crate::keys::Chord;
use crate::platform::{Geometry, Platform, Pointer, Presence, SessionStatus};
use crate::protocol::{Button, Direction, Point};
use crate::screenshot::Frame;

pub struct Screen {
    shades: RefCell<VecDeque<u8>>,
    /// How many captures were taken.
    pub captures: Cell<usize>,
}

impl Screen {
    /// A screen that shows `shades` one capture after another, then the last one for good.
    pub fn showing(shades: &[u8]) -> Self {
        Self {
            shades: RefCell::new(shades.iter().copied().collect()),
            captures: Cell::new(0),
        }
    }
}

impl Platform for Screen {
    type Capture = u8;

    fn geometry(&self) -> Result<Geometry, String> {
        Ok(Geometry {
            point_width: 100.0,
            point_height: 50.0,
            pixel_width: 200.0,
            pixel_height: 100.0,
        })
    }

    fn session_status(&self) -> SessionStatus {
        SessionStatus {
            locked: false,
            display_asleep: false,
        }
    }

    fn capture(&self) -> Result<u8, String> {
        self.captures.set(self.captures.get() + 1);
        let mut shades = self.shades.borrow_mut();
        let shade = if shades.len() > 1 {
            shades.pop_front()
        } else {
            shades.front().copied()
        };
        shade.ok_or_else(|| "no display".to_owned())
    }

    fn scale(&self, shade: &u8, max_width: u32) -> Result<Frame, String> {
        let width = max_width.min(200);
        let height = width / 2;
        Ok(Frame {
            width,
            height,
            rgba: vec![*shade; (width * height * 4) as usize],
        })
    }

    fn cursor(&self) -> Result<Point, String> {
        Ok(Point { x: 0.0, y: 0.0 })
    }

    fn click_at(&self, _: Point, _: Button, _: u8) -> Result<(), String> {
        Ok(())
    }

    fn drag(&self, _: Point, _: &[Point], _: &mut dyn FnMut(Point)) -> Result<(), String> {
        Ok(())
    }

    fn type_text(&self, _: &str) -> Result<(), String> {
        Ok(())
    }

    fn key(&self, _: Chord) -> Result<(), String> {
        Ok(())
    }

    fn scroll(&self, _: Point, _: Direction, _: u32) -> Result<(), String> {
        Ok(())
    }
}

/// A pointer that is drawn nowhere and only remembers where it is.
pub struct Drawn(Option<Point>);

impl Pointer for Drawn {
    fn new(_: &Look) -> Self {
        Self(None)
    }

    fn show(&mut self, _: Presence) {}

    fn hide(&mut self) {
        self.0 = None;
    }

    fn place(&mut self, at: Point) {
        self.0 = Some(at);
    }

    fn flash(&mut self) {}

    fn wait(&mut self, _: Duration) {}

    fn tip(&self) -> Option<Point> {
        self.0
    }
}
