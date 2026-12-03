// Plays every story whose id matches the first argument in a WKWebView, the engine the app runs
// on, against a Storybook already serving at STORYBOOK_URL. `make stories` starts one and runs this.
// Prints "<passed> of <run>", then each failure with its reason; exits 1 when one failed.
import AppKit
import WebKit

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

final class Told: NSObject, WKScriptMessageHandler {
  var next: ((String) -> Void)?
  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    next?(m.body as? String ?? "")
  }
}

let told = Told()
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
// A hidden window's timers would be throttled, and stories wait on them.
if #available(macOS 14, *) { config.preferences.inactiveSchedulingPolicy = .none }
config.userContentController.add(told, name: "told")
// storyFinished says "success" even after the play threw, so a thrown play is remembered and
// turns the finish into a failure. The others mean the story never got to finish.
config.userContentController.addUserScript(WKUserScript(source: """
  (() => {
    const say = (s) => webkit.messageHandlers.told.postMessage(s);
    const wait = setInterval(() => {
      const ch = window.__STORYBOOK_ADDONS_CHANNEL__;
      if (!ch) return;
      clearInterval(wait);
      let why = '';
      ch.on('storyFinished', (e) =>
        say(e.storyId + '|' + (e.status === 'success' && !why ? 'ok' : 'bad ' + why)));
      for (const n of ['playFunctionThrewException', 'storyThrewException', 'storyErrored', 'storyMissing'])
        ch.on(n, (e) => {
          why = (e?.message ?? e?.description ?? String(e)).replace(/\\u001b\\[\\d+m/g, '').slice(0, 1600);
          if (n !== 'playFunctionThrewException') say('*|bad ' + why);
        });
    }, 5);
  })()
  """, injectionTime: .atDocumentStart, forMainFrameOnly: true))

// WebKit matches :focus and :focus-within only in the key window. This one says it is key
// without becoming it, so stories about keyboard focus pass while the owner keeps working.
final class KeyWindow: NSWindow {
  override var isKeyWindow: Bool { true }
  override var canBecomeKey: Bool { true }
}
let window = KeyWindow(
  contentRect: NSRect(x: 100, y: 100, width: 1, height: 1), styleMask: [.borderless],
  backing: .buffered, defer: false)
window.isReleasedWhenClosed = false
window.alphaValue = 0
window.ignoresMouseEvents = true
window.level = .floating
window.canHide = false
window.collectionBehavior = [.stationary, .ignoresCycle, .canJoinAllSpaces]
let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 800), configuration: config)
window.contentView!.autoresizesSubviews = false
window.contentView!.addSubview(view)
window.orderFrontRegardless()
window.makeFirstResponder(view)

Task { @MainActor in
  let base = ProcessInfo.processInfo.environment["STORYBOOK_URL"] ?? "http://127.0.0.1:6016"
  let only = try! NSRegularExpression(pattern: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : ".")
  let (data, _) = try! await URLSession.shared.data(from: URL(string: base + "/index.json")!)
  let entries = (try! JSONSerialization.jsonObject(with: data) as! [String: Any])["entries"]
    as! [String: [String: Any]]
  let ids = entries.values.filter { $0["type"] as? String == "story" }.map { $0["id"] as! String }
    .filter { only.firstMatch(in: $0, range: NSRange($0.startIndex..., in: $0)) != nil }.sorted()
  var passed = 0
  var failed: [String] = []
  for id in ids {
    let result: String = await withCheckedContinuation { k in
      var done = false
      let end: (String) -> Void = { s in if !done { done = true; k.resume(returning: s) } }
      told.next = { s in
        let p = s.split(separator: "|", maxSplits: 1).map(String.init)
        if p[0] == id || p[0] == "*" { end(p.count > 1 ? p[1] : "bad") }
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + 25) { end("timeout") }
      view.load(URLRequest(url: URL(string: base + "/iframe.html?id=\(id)&viewMode=story")!))
    }
    if result == "ok" { passed += 1 } else { failed.append(id + "\n   " + result) }
  }
  print("\(passed) of \(ids.count)")
  failed.forEach { print($0) }
  exit(failed.isEmpty && !ids.isEmpty ? 0 : 1)
}
app.run()
