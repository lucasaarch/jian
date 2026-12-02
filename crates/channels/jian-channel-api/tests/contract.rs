//! What every channel promises: the reconnect backoff, and a pairing code that never prints.

use std::time::Duration;

use jian_channel_api::{Backoff, ChannelEvent, PairingPrompt};

#[test]
fn backoff_doubles_and_stops_at_the_cap() {
    let backoff = Backoff::new(Duration::from_secs(2), Duration::from_secs(60));
    let waits: Vec<u64> = (0..7).map(|n| backoff.delay(n).as_secs()).collect();
    assert_eq!(waits, [2, 4, 8, 16, 32, 60, 60]);
    // A huge attempt count neither overflows nor passes the cap.
    assert_eq!(backoff.delay(u32::MAX), Duration::from_secs(60));
    // A cap below the first wait is the first wait.
    let odd = Backoff::new(Duration::from_secs(5), Duration::from_secs(1));
    assert_eq!(odd.delay(3), Duration::from_secs(5));
}

#[test]
fn a_pairing_prompt_never_prints_its_code() {
    let qr = PairingPrompt::Qr {
        payload: "2@secret-qr-payload".to_owned(),
    };
    let code = PairingPrompt::Code {
        code: "ABCD-1234".to_owned(),
    };
    let printed = format!("{qr:?} {code:?}");
    assert!(!printed.contains("secret-qr-payload") && !printed.contains("ABCD-1234"));
    let event = format!("{:?}", ChannelEvent::Pairing(qr));
    assert!(!event.contains("secret-qr-payload"));
}
