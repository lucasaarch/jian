//! An agent's pointer as layers: the dart `cursor` draws, the pill with its name in the system font,
//! and the ripple of a click, which Core Animation draws. Whoever has a layer to put it in shows the
//! same pointer: the helper in a window over every app, and the app's browser over a page.

use std::time::Duration;

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{AnyThread, MainThreadMarker};
use objc2_app_kit::{NSColor, NSFont, NSFontWeightMedium, NSImage, NSScreen};
use objc2_core_foundation::{CFType, CGPoint, CGRect, CGSize};
use objc2_foundation::{NSData, NSNumber, NSString};
use objc2_quartz_core::{CABasicAnimation, CALayer, CAMediaTiming, CATextLayer, kCATruncationEnd};

use crate::cursor::{
    Art, LABEL_FONT_POINTS, LABELLED_HEIGHT, Look, PILL_HEIGHT, PILL_MARGIN, PILL_MAX_WIDTH,
    PILL_OFFSET, PILL_PADDING, PILL_SHADOW_BLUR, PILL_SHADOW_OFFSET, PILL_SHADOW_OPACITY,
    RIPPLE_RADIUS, RIPPLE_START, RIPPLE_STROKE,
};

/// The dart is drawn once at three pixels a point, sharp on any display there is.
const DART_SCALE: f64 = 3.0;
const RIPPLE: Duration = Duration::from_millis(300);
/// How much of it shows while the agent works.
pub const ACTIVE_ALPHA: f64 = 0.94;
/// How much of it shows between one thing and the next.
pub const IDLE_ALPHA: f64 = 0.18;

/// A pointer as layers, in a layer of its own whose y counts from the bottom.
pub struct Drawn {
    /// What to add to where it is shown.
    pub layer: Retained<CALayer>,
    /// How large it is, in points.
    pub size: CGSize,
    /// Where the tip is in it, from its top-left corner on both axes, in points.
    pub tip: f64,
    sprite: Retained<CALayer>,
    ripple: Retained<CALayer>,
}

impl Drawn {
    /// The pointer that looks like `look`.
    #[must_use]
    pub fn new(mtm: MainThreadMarker, look: &Look) -> Self {
        let art = Art::draw(look.color, None, DART_SCALE);
        let dart = CGSize::new(
            art.width as f64 / DART_SCALE,
            art.height as f64 / DART_SCALE,
        );
        let tip = f64::from(art.tip()) / DART_SCALE;
        let color = NSColor::colorWithSRGBRed_green_blue_alpha(
            f64::from(look.color[0]) / 255.0,
            f64::from(look.color[1]) / 255.0,
            f64::from(look.color[2]) / 255.0,
            1.0,
        );
        let pixels_per_point = NSScreen::mainScreen(mtm).map_or(2.0, |s| s.backingScaleFactor());

        // The name first: how wide it sets decides how wide the pill and the window are.
        let label = (!look.label.is_empty()).then(|| {
            let text = CATextLayer::new();
            // SAFETY: `NSFontWeightMedium` is an immutable constant that AppKit defines for the life of the process.
            let font =
                NSFont::systemFontOfSize_weight(LABEL_FONT_POINTS, unsafe { NSFontWeightMedium });
            // SAFETY: `text` and `font` are live objects of the classes these setters belong to, and an `NSFont`
            // is toll-free bridged to the `CTFont` that `setFont` takes.
            unsafe {
                text.setString(Some(as_object(&*NSString::from_str(&look.label))));
                // An NSFont is a CTFont, which is what the layer reads.
                text.setFont(Some(&*Retained::as_ptr(&font).cast::<CFType>()));
            }
            text.setFontSize(LABEL_FONT_POINTS);
            text.setForegroundColor(Some(&NSColor::whiteColor().CGColor()));
            text.setContentsScale(pixels_per_point);
            // A name wider than the pill ends in an ellipsis.
            // SAFETY: `kCATruncationEnd` is an immutable constant that Core Animation defines for the life of the process.
            text.setTruncationMode(unsafe { kCATruncationEnd });
            let wanted = text.preferredFrameSize();
            let size = CGSize::new(
                wanted
                    .width
                    .ceil()
                    .clamp(1.0, PILL_MAX_WIDTH - PILL_PADDING * 2.0),
                wanted.height.ceil().clamp(1.0, PILL_HEIGHT),
            );
            (text, size)
        });
        let pill_width = label
            .as_ref()
            .map(|(_, size)| size.width + PILL_PADDING * 2.0);
        let size = match pill_width {
            Some(pill) => CGSize::new(
                (tip + PILL_OFFSET.0 + pill + PILL_MARGIN).max(dart.width),
                LABELLED_HEIGHT.max(dart.height),
            ),
            None => dart,
        };
        let root = CALayer::new();
        root.setFrame(CGRect::new(CGPoint::new(0.0, 0.0), size));

        // Core Animation counts y from the bottom, the measures here from the top: `down` is
        // how far below the window's top edge a layer's lower edge is.
        let from_top = |down: f64| size.height - down;

        // Under everything, a ring in the agent's colour that grows from the tip.
        let ripple = CALayer::new();
        let diameter = RIPPLE_RADIUS * 2.0;
        ripple.setBounds(CGRect::new(
            CGPoint::new(0.0, 0.0),
            CGSize::new(diameter, diameter),
        ));
        ripple.setPosition(CGPoint::new(tip, from_top(tip)));
        ripple.setCornerRadius(RIPPLE_RADIUS);
        ripple.setBorderWidth(RIPPLE_STROKE);
        ripple.setBorderColor(Some(&color.CGColor()));
        ripple.setOpacity(0.0);
        root.addSublayer(&ripple);

        if let (Some((text, text_size)), Some(pill_width)) = (label, pill_width) {
            let pill = CALayer::new();
            pill.setFrame(CGRect::new(
                CGPoint::new(
                    tip + PILL_OFFSET.0,
                    from_top(tip + PILL_OFFSET.1 + PILL_HEIGHT),
                ),
                CGSize::new(pill_width, PILL_HEIGHT),
            ));
            pill.setCornerRadius(PILL_HEIGHT / 2.0);
            pill.setBackgroundColor(Some(&NSColor::blackColor().CGColor()));
            pill.setShadowOpacity(PILL_SHADOW_OPACITY as f32);
            pill.setShadowRadius(PILL_SHADOW_BLUR);
            pill.setShadowOffset(CGSize::new(0.0, -PILL_SHADOW_OFFSET));
            text.setFrame(CGRect::new(
                CGPoint::new(PILL_PADDING, (PILL_HEIGHT - text_size.height) / 2.0),
                text_size,
            ));
            pill.addSublayer(&text);
            root.addSublayer(&pill);
        }

        // The dart last, over the pill's corner, as the other platforms draw it.
        let sprite = CALayer::new();
        sprite.setFrame(CGRect::new(CGPoint::new(0.0, from_top(dart.height)), dart));
        match art.png() {
            Ok(png) => match NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(&png)) {
                // SAFETY: `sprite` is a live layer and `image` a live object; `contents` takes any object.
                Some(image) => unsafe { sprite.setContents(Some(as_object(&*image))) },
                None => eprintln!("computer-helper: the pointer's image did not decode"),
            },
            Err(error) => eprintln!("computer-helper: pointer: {error}"),
        }
        root.addSublayer(&sprite);

        Self {
            layer: root,
            size,
            tip,
            sprite,
            ripple,
        }
    }

    /// The ripple of a click under the tip.
    pub fn flash(&self) {
        let seconds = RIPPLE.as_secs_f64();
        let start = RIPPLE_START / RIPPLE_RADIUS;
        self.ripple
            .addAnimation_forKey(&animation("transform.scale", start, 1.0, seconds), None);
        self.ripple
            .addAnimation_forKey(&animation("opacity", 0.6, 0.0, seconds), None);
        // The dart dims and recovers with the ripple, as a press would.
        self.sprite
            .addAnimation_forKey(&animation("opacity", 0.72, 1.0, seconds), None);
    }
}

fn animation(key_path: &str, from: f64, to: f64, seconds: f64) -> Retained<CABasicAnimation> {
    let animation = CABasicAnimation::animationWithKeyPath(Some(&NSString::from_str(key_path)));
    // SAFETY: `animation` is a live object and `NSNumber` is a valid value for these properties.
    unsafe {
        animation.setFromValue(Some(as_object(&*NSNumber::new_f64(from))));
        animation.setToValue(Some(as_object(&*NSNumber::new_f64(to))));
    }
    animation.setDuration(seconds);
    animation
}

fn as_object<T: objc2::Message>(value: &T) -> &AnyObject {
    // Every Objective-C object is an AnyObject; the cast only forgets its class.
    // SAFETY: every Objective-C object starts with the layout of `AnyObject`, so the reference stays valid.
    unsafe { &*std::ptr::from_ref::<T>(value).cast::<AnyObject>() }
}
