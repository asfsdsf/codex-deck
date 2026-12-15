import AppKit
import ApplicationServices

extension NativeOperations {

  /// A read-only end-to-end check for the settings page.
  func check() -> JSONObject {
    var items: [JSONObject] = []
    func add(_ id: String, _ label: String, _ ok: Bool, _ detail: String? = nil) {
      var item: JSONObject = ["id": id, "label": label, "ok": ok]
      if let detail { item["detail"] = detail }
      items.append(item)
    }
    add("accessibility", "Accessibility permission", Permissions.accessibility)
    add("screen_recording", "Screen Recording permission", Permissions.screenRecording)
    if Permissions.accessibility, let finder = Apps.running("com.apple.finder") {
      let element = AXUIElementCreateApplication(finder.processIdentifier)
      let menu = AX.element(element, kAXMenuBarAttribute)
      add("ax_read", "Read an app's accessibility tree", menu != nil)
    } else {
      add("ax_read", "Read an app's accessibility tree", false, "Needs Accessibility")
    }
    if Permissions.screenRecording {
      do {
        let content = try blocking { try await Capture.shareable() }
        add("capture", "List windows for screenshots", !content.displays.isEmpty)
      } catch {
        add("capture", "List windows for screenshots", false, "\(error)")
      }
    } else {
      add("capture", "List windows for screenshots", false, "Needs Screen Recording")
    }
    let ok = items.allSatisfy { $0["ok"] as? Bool == true }
    return [
      "ok": ok, "items": items,
      "message": ok ? "Computer use is ready." : "Some checks failed; see the items.",
    ]
  }
}
