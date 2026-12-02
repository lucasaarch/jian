//! What the app that has the helper asks of macOS on the person's side: whether they allowed it, and
//! whether they pressed Escape to have their computer back.

use std::ffi::c_void;
use std::ptr::NonNull;

use block2::RcBlock;
use core_foundation::base::TCFType;
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::string::{CFString, CFStringRef};
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{MainThreadMarker, msg_send};
use objc2_app_kit::{NSEvent, NSEventMask, NSWorkspace};
use objc2_foundation::{NSString, NSURL};

/// `kVK_Escape`.
const ESCAPE: u16 = 53;
/// `kCGEventSourceUnixProcessID`: who posted an event, and 0 for a keyboard.
const POSTED_BY: u32 = 41;

unsafe extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
    fn CGEventGetIntegerValueField(event: *mut c_void, field: u32) -> i64;
}

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    static kAXTrustedCheckOptionPrompt: CFStringRef;
    fn AXIsProcessTrusted() -> u8;
    fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> u8;
}

/// Whether the person allowed this app to read the screen. A process is told once and keeps what it
/// was told: ask in a new one.
#[must_use]
pub fn may_see() -> bool {
    // SAFETY: takes nothing, and only reads.
    unsafe { CGPreflightScreenCaptureAccess() }
}

/// Whether the person allowed this app to move the pointer and to type.
#[must_use]
pub fn may_act() -> bool {
    // SAFETY: takes nothing, and only reads.
    unsafe { AXIsProcessTrusted() != 0 }
}

/// Has macOS ask the person to let this app read the screen, which it does once.
pub fn ask_to_see() {
    // SAFETY: takes nothing.
    unsafe { CGRequestScreenCaptureAccess() };
}

/// Has macOS ask the person to let this app move the pointer and type.
pub fn ask_to_act() {
    // SAFETY: the key is a constant of the system's, and the dictionary lives through the call.
    unsafe {
        let key = CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt);
        let options = CFDictionary::from_CFType_pairs(&[(key, CFBoolean::true_value())]);
        AXIsProcessTrustedWithOptions(options.as_concrete_TypeRef());
    }
}

/// Shows the person a page of the system's settings on privacy.
pub fn show_settings(page: &str) {
    let address = format!("x-apple.systempreferences:com.apple.preference.security?{page}");
    if let Some(url) = NSURL::URLWithString(&NSString::from_str(&address)) {
        NSWorkspace::sharedWorkspace().openURL(&url);
    }
}

/// While it lives, hears the Escape of the person's keyboard in every other app. What an agent
/// presses is not theirs, and is not heard.
pub struct EscapeWatch(Option<Retained<AnyObject>>);

impl EscapeWatch {
    /// Calls `pressed` each time. macOS tells of keys only who may act ([`may_act`]).
    #[must_use]
    pub fn new(_: MainThreadMarker, pressed: impl Fn() + 'static) -> Self {
        let seen = RcBlock::new(move |event: NonNull<NSEvent>| {
            // SAFETY: the event is AppKit's, alive for this call, and so is what it was made of,
            // which is null for one that was made of nothing.
            let theirs = unsafe {
                let event = event.as_ref();
                let made_of: *mut c_void = msg_send![event, CGEvent];
                event.keyCode() == ESCAPE
                    && !made_of.is_null()
                    && CGEventGetIntegerValueField(made_of, POSTED_BY) == 0
            };
            if theirs {
                pressed();
            }
        });
        Self(NSEvent::addGlobalMonitorForEventsMatchingMask_handler(
            NSEventMask::KeyDown,
            &seen,
        ))
    }
}

impl Drop for EscapeWatch {
    fn drop(&mut self) {
        if let Some(monitor) = self.0.take() {
            // SAFETY: it is what adding it gave, and is taken away once.
            unsafe { NSEvent::removeMonitor(&monitor) };
        }
    }
}
