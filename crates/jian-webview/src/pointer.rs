//! An agent's pointer over a page: the one `jian-computer-use` draws over the screen, moved as it
//! moves there, so an agent looks the same wherever it works.

use std::cell::{Cell, RefCell};
use std::time::Duration;

use dispatch2::{DispatchQueue, DispatchTime};
use jian_computer_use::{ACTIVE_ALPHA, Drawn, IDLE_ALPHA, Look, Point, glide};
use objc2::rc::Retained;
use objc2::runtime::NSObjectProtocol;
use objc2::{MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{NSAutoresizingMaskOptions, NSEvent, NSView};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use objc2_quartz_core::CATransaction;

/// As on the screen: without anything to do for this long it is faint.
const IDLE: Duration = Duration::from_secs(30);

define_class!(
    // SAFETY: NSView asks nothing of a subclass that this does not keep, and there is no Drop.
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "JianPagePointer"]
    struct Over;

    // SAFETY: NSObjectProtocol asks nothing.
    unsafe impl NSObjectProtocol for Over {}

    impl Over {
        /// It is only looked at: what is pressed there is the page.
        #[unsafe(method(hitTest:))]
        fn hit(&self, _: NSPoint) -> *mut NSView {
            std::ptr::null_mut()
        }
    }
);

struct Shown {
    over: Retained<Over>,
    drawn: Drawn,
    look: Look,
    tip: Point,
}

/// The pointer of one page, which is there once an agent acts in it.
#[derive(Default)]
pub struct Pointer {
    look: RefCell<Look>,
    shown: RefCell<Option<Shown>>,
    /// Counts what it did, which what makes it faint looks at.
    turns: Cell<u64>,
}

impl Shown {
    fn new(mtm: MainThreadMarker, view: &NSView, look: &Look) -> Self {
        let bounds = view.bounds();
        // SAFETY: NSView's init, on the main thread.
        let over: Retained<Over> = unsafe { msg_send![Over::alloc(mtm), initWithFrame: bounds] };
        over.setAutoresizingMask(
            NSAutoresizingMaskOptions::ViewWidthSizable
                | NSAutoresizingMaskOptions::ViewHeightSizable,
        );
        over.setWantsLayer(true);
        let drawn = Drawn::new(mtm, look);
        if let Some(layer) = over.layer() {
            layer.setMasksToBounds(true);
            // Over what the page draws, which comes after it in the same layer.
            layer.setZPosition(1000.0);
            layer.addSublayer(&drawn.layer);
        }
        view.addSubview(&over);
        Self {
            over,
            drawn,
            look: look.clone(),
            tip: begins(view),
        }
    }

    /// Where the tip is, at once and not on the way there.
    fn place(&mut self, at: Point) {
        self.tip = at;
        let NSSize { width, height } = self.drawn.size;
        let tall = self.over.bounds().size.height;
        let origin = NSPoint::new(
            at.x - self.drawn.tip,
            tall - at.y - (height - self.drawn.tip),
        );
        still(|| {
            let frame = NSRect::new(origin, NSSize::new(width, height));
            self.drawn.layer.setFrame(frame);
        });
    }

    fn show(&self, alpha: f64) {
        #[allow(clippy::cast_possible_truncation, reason = "an opacity")]
        still(|| self.drawn.layer.setOpacity(alpha as f32));
    }
}

/// Does it without the moment Core Animation would take over it.
fn still(work: impl FnOnce()) {
    CATransaction::begin();
    CATransaction::setDisableActions(true);
    work();
    CATransaction::commit();
}

/// Where the person's own pointer is over the page, as on the screen, and else in the middle of it.
fn begins(view: &NSView) -> Point {
    let bounds = view.bounds();
    let own = view.window().map(|window| {
        let at = window.convertPointFromScreen(NSEvent::mouseLocation());
        view.convertPoint_fromView(at, None)
    });
    let inside = own.filter(|at| {
        (0.0..bounds.size.width).contains(&at.x) && (0.0..bounds.size.height).contains(&at.y)
    });
    let tall = bounds.size.height;
    inside.map_or(
        Point {
            x: bounds.size.width / 2.0,
            y: tall / 2.0,
        },
        |at| Point {
            x: at.x,
            y: if view.isFlipped() { at.y } else { tall - at.y },
        },
    )
}

impl Pointer {
    /// Whose it is. One that is there is drawn anew where it stands.
    pub fn dress(&self, look: Look) {
        self.look.replace(look);
    }

    /// The way to `to`, and how long it rests at each point of it. `seen` when somebody has the page
    /// before them: for nobody it is there at once.
    pub fn way(
        &self,
        mtm: MainThreadMarker,
        view: &NSView,
        to: Point,
        seen: bool,
    ) -> Vec<(Point, Duration)> {
        self.turns.set(self.turns.get() + 1);
        let look = self.look.borrow().clone();
        let mut shown = self.shown.borrow_mut();
        let stood = shown.as_ref().map(|shown| shown.tip);
        if shown.as_ref().is_some_and(|shown| shown.look != look)
            && let Some(old) = shown.take()
        {
            old.over.removeFromSuperview();
        }
        let shown = shown.get_or_insert_with(|| Shown::new(mtm, view, &look));
        // A page that was loaded meanwhile has its own over it.
        if let Some(from) = stood {
            shown.place(from);
        } else {
            shown.place(shown.tip);
        }
        shown.show(ACTIVE_ALPHA);
        if seen {
            glide(shown.tip, to)
        } else {
            vec![(to, Duration::ZERO)]
        }
    }

    pub fn place(&self, at: Point) {
        if let Some(shown) = &mut *self.shown.borrow_mut() {
            shown.place(at);
        }
    }

    pub fn flash(&self) {
        if let Some(shown) = &*self.shown.borrow() {
            shown.drawn.flash();
        }
    }

    /// What is done when nothing follows for a while: `faint` is called then, with which turn it was.
    pub fn rests(&self, faint: impl FnOnce(u64) + Send + 'static) {
        if self.shown.borrow().is_none() {
            return;
        }
        let turn = self.turns.get();
        let when = DispatchTime::try_from(IDLE).unwrap_or(DispatchTime::FOREVER);
        let _ = DispatchQueue::main().after(when, move || faint(turn));
    }

    pub fn faint(&self, turn: u64) {
        if self.turns.get() == turn
            && let Some(shown) = &*self.shown.borrow()
        {
            shown.show(IDLE_ALPHA);
        }
    }

    /// It leaves the page.
    pub fn leave(&self) {
        if let Some(shown) = self.shown.take() {
            shown.over.removeFromSuperview();
        }
    }

    /// Goes on over another page, which the one it was over opened.
    pub fn follow(&self, to: &Self) {
        to.dress(self.look.borrow().clone());
        self.leave();
    }

    /// Where its tip is, when it is there.
    pub fn tip(&self) -> Option<Point> {
        self.shown.borrow().as_ref().map(|shown| shown.tip)
    }
}
