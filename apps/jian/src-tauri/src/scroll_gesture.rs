use std::ptr::NonNull;

use block2::RcBlock;
use objc2_app_kit::{NSEvent, NSEventMask};
use tauri::{AppHandle, Emitter};

/// Sends AppKit's phased scroll events so the panel can tell a trackpad release from a pause.
pub fn start(app: AppHandle) {
    let seen = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
        // SAFETY: AppKit keeps this event alive for the duration of the monitor callback.
        let native = unsafe { event.as_ref() };
        let phase = native.phase().0 as u32;
        if phase != 0 {
            let _ = app.emit("trackpad-scroll-phase", phase);
        }
        event.as_ptr()
    });

    // SAFETY: the monitor returns the same event without changing or retaining it.
    let monitor = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::ScrollWheel, &seen)
    };
    // The monitor and callback remain installed for the lifetime of the app.
    std::mem::forget(monitor);
}
