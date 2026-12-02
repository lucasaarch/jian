use super::*;

fn ours(public: &str, return_to: &str) -> bool {
    return_to_is_ours(return_to, Some(&PublicUrl::parse(public).unwrap()))
}

#[test]
fn return_to_sits_under_the_public_url_and_nowhere_else() {
    let base = "https://jian.example.com";
    assert!(ours(base, "https://jian.example.com/settings/connect?x=1"));
    assert!(ours(base, "https://jian.example.com"));
    assert!(!ours(base, "https://evil.example.com/settings"));
    assert!(!ours(base, "https://jian.example.com.evil.com/"));
    assert!(!ours(base, "https://jian.example.com@evil.com/"));
    assert!(!ours(base, "https://user:pw@jian.example.com/"));
    assert!(!ours(base, "http://jian.example.com/"));
    assert!(!ours(base, "https://jian.example.com:8443/"));
    assert!(!ours(base, "//evil.example.com/"));
    assert!(!ours(base, "javascript:alert(1)"));
    assert!(!ours(base, "/relative"));
    assert!(ours("https://x.com/panel", "https://x.com/panel/a"));
    assert!(!ours("https://x.com/panel", "https://x.com/panelx"));
    assert!(!ours("https://x.com/panel", "https://x.com/other"));
}

#[test]
fn a_loopback_return_to_is_ours_only_on_the_local_build() {
    let base = "https://jian.example.com";
    for return_to in [
        "http://127.0.0.1:1/jian/settings",
        "http://localhost:5173/x",
        "http://[::1]:9/x",
    ] {
        assert_eq!(
            ours(base, return_to),
            cfg!(feature = "local"),
            "{return_to}"
        );
    }
    // Never a host that only looks like loopback, nor a credentialed one.
    assert!(!ours(base, "http://127.0.0.1.evil.com/"));
    assert!(!ours(base, "http://localhost@evil.com/"));
    assert!(!ours(base, "https://evil.com/?http://127.0.0.1/"));
}

#[test]
fn without_a_public_url_nothing_is_ours() {
    assert!(!return_to_is_ours("https://jian.example.com/", None));
}
