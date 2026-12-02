//! An agent's pointer on macOS: what [`Drawn`] draws, in a borderless window above every app that
//! never takes a click or focus. Core Animation draws the click ripple, so nothing here keeps a timer;
//! it only needs the main run loop the helper runs on.

use std::time::Duration;

use objc2::rc::Retained;
use objc2::{MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSBackingStoreType, NSColor, NSScreen, NSStatusWindowLevel, NSView, NSWindow,
    NSWindowCollectionBehavior, NSWindowStyleMask,
};
use objc2_core_foundation::{CGPoint, CGRect};
use objc2_foundation::{NSDate, NSPoint, NSRunLoop};

use super::drawn::{ACTIVE_ALPHA, Drawn, IDLE_ALPHA};
use crate::cursor::Look;
use crate::platform::{Pointer, Presence};
use crate::protocol::Point;

struct Overlay {
    window: Retained<NSWindow>,
    drawn: Drawn,
}

pub struct MacPointer {
    mtm: MainThreadMarker,
    look: Look,
    overlay: Option<Overlay>,
    tip: Option<Point>,
}

impl MacPointer {
    fn overlay(&mut self) -> &Overlay {
        let (mtm, look) = (self.mtm, &self.look);
        self.overlay.get_or_insert_with(|| Overlay::new(mtm, look))
    }

    fn position(&mut self) {
        let Some(tip) = self.tip else { return };
        // AppKit counts from the bottom-left of the primary screen, the protocol from its top-left.
        let screen_height = NSScreen::screens(self.mtm)
            .firstObject()
            .map_or(0.0, |screen| screen.frame().size.height);
        let overlay = self.overlay();
        let origin = NSPoint::new(
            tip.x - overlay.drawn.tip,
            screen_height - tip.y - (overlay.drawn.size.height - overlay.drawn.tip),
        );
        overlay.window.setFrameOrigin(origin);
    }
}

impl Pointer for MacPointer {
    #[allow(
        clippy::expect_used,
        reason = "the helper answers every request on the main thread; anything else is a bug that must stop the helper"
    )]
    fn new(look: &Look) -> Self {
        Self {
            // The helper answers every request on the main thread, where AppKit lives.
            mtm: MainThreadMarker::new().expect("pointers are made on the main thread"),
            look: look.clone(),
            overlay: None,
            tip: None,
        }
    }

    fn show(&mut self, presence: Presence) {
        let window = &self.overlay().window;
        window.setAlphaValue(if presence == Presence::Active {
            ACTIVE_ALPHA
        } else {
            IDLE_ALPHA
        });
        window.orderFrontRegardless();
        self.position();
    }

    fn hide(&mut self) {
        if let Some(overlay) = &self.overlay {
            overlay.window.orderOut(None);
        }
        self.tip = None;
    }

    fn place(&mut self, at: Point) {
        self.tip = Some(at);
        self.position();
    }

    fn flash(&mut self) {
        self.overlay().drawn.flash();
    }

    fn wait(&mut self, pause: Duration) {
        if pause.is_zero() {
            return;
        }
        // Running the loop, not sleeping, lets the window server and Core Animation draw.
        let until = NSDate::dateWithTimeIntervalSinceNow(pause.as_secs_f64());
        NSRunLoop::currentRunLoop().runUntilDate(&until);
    }

    fn tip(&self) -> Option<Point> {
        self.tip
    }
}

/// A session that ends, or an agent that was renamed, takes its window off the screen.
impl Drop for MacPointer {
    fn drop(&mut self) {
        if let Some(overlay) = &self.overlay {
            overlay.window.orderOut(None);
        }
    }
}

impl Overlay {
    #[allow(
        clippy::expect_used,
        reason = "a view made with `wantsLayer` always has a layer"
    )]
    fn new(mtm: MainThreadMarker, look: &Look) -> Self {
        let drawn = Drawn::new(mtm, look);
        let frame = CGRect::new(CGPoint::new(0.0, 0.0), drawn.size);

        // Borderless windows never become key or main, so the pointer cannot take focus.
        // SAFETY: `mtm` proves this is the main thread, which `NSWindow` requires, and `frame` is a plain value.
        let window = unsafe {
            NSWindow::initWithContentRect_styleMask_backing_defer(
                NSWindow::alloc(mtm),
                frame,
                NSWindowStyleMask::Borderless,
                NSBackingStoreType::Buffered,
                false,
            )
        };
        // Owned by Rust: AppKit must not release it again on close.
        // SAFETY: this `Retained` owns the window, so AppKit must not release it a second time when it closes.
        unsafe { window.setReleasedWhenClosed(false) };
        window.setOpaque(false);
        window.setBackgroundColor(Some(&NSColor::clearColor()));
        window.setHasShadow(false);
        window.setLevel(NSStatusWindowLevel);
        window.setIgnoresMouseEvents(true);
        window.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Stationary,
        );

        let view = NSView::initWithFrame(NSView::alloc(mtm), frame);
        view.setWantsLayer(true);
        let root = view.layer().expect("a layer-backed view has a layer");
        window.setContentView(Some(&view));
        root.addSublayer(&drawn.layer);

        window.setAlphaValue(0.0);
        Self { window, drawn }
    }
}
