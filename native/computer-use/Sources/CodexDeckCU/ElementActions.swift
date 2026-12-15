import AppKit

enum ElementActions {
  static let setters = ["setValue": kAXValueAttribute, "setFocused": kAXFocusedAttribute,
                        "setSelected": kAXSelectedAttribute, "setExpanded": kAXExpandedAttribute]
  static func names(_ element: AXUIElement) -> [String] {
    AX.actions(element).map(AX.displayName(ofAction:)) + setters.compactMap { AX.isSettable(element, $1) ? $0 : nil }.sorted()
  }

  static func schema(_ action: String) -> JSONObject {
    let argument: JSONObject = action == "setValue" ? ["type": ["string", "number", "boolean"]] :
      setters[action] != nil ? ["type": "boolean"] : ["not": JSONObject()]
    return ["type": "object", "properties": ["argument": argument], "required": setters[action] == nil ? [] : ["argument"],
            "additionalProperties": false]
  }

  static func range(in value: String, params p: JSONObject) throws -> CFRange {
    let text = try p.requireString("text")
    let prefix = p["prefix"] as? String ?? "", suffix = p["suffix"] as? String ?? ""
    let match = (value as NSString).range(of: prefix + text + suffix, options: .literal)
    guard match.location != NSNotFound else { throw HelperError("not-found", "Text or surrounding context was not found.") }
    let start = match.location + prefix.utf16.count, length = text.utf16.count
    switch p.string("selectionType") ?? "text" {
    case "text": return CFRange(location: start, length: length)
    case "cursor_before": return CFRange(location: start, length: 0)
    case "cursor_after": return CFRange(location: start + length, length: 0)
    default: throw HelperError("invalid-input", "Invalid selectionType.")
    }
  }

  static func perform(_ method: NativeMethod, _ element: AXUIElement, _ p: JSONObject) throws {
    if method == .selectText {
      guard let value = AX.string(element, kAXValueAttribute) else { throw HelperError("invalid-input", "No text value.") }
      var range = try range(in: value, params: p)
      guard let selection = AXValueCreate(.cfRange, &range) else { throw HelperError("internal", "Invalid selection.") }
      try AX.set(element, kAXSelectedTextRangeAttribute, selection)
      return
    }
    let name: String
    switch method {
    case .invoke: name = "Press"
    case .setValue: name = "setValue"
    default: name = try p.requireString("action")
    }
    if let attribute = setters[name] {
      let value = p[method == .setValue ? "value" : "argument"]
      guard AX.isSettable(element, attribute) else { throw HelperError("invalid-input", "\(attribute) is read-only.") }
      if let value = value as? NSNumber, name == "setValue" || CFGetTypeID(value) == CFBooleanGetTypeID() {
        try AX.set(element, attribute, value)
      } else if name == "setValue", let value = value as? String {
        try AX.set(element, attribute, value as CFString)
      } else { throw HelperError("invalid-input", "Check getActionSchema for the expected argument.") }
      return
    }
    guard p["argument"] == nil, let action = AX.actions(element).first(where: {
      $0 == name || AX.displayName(ofAction: $0).caseInsensitiveCompare(name) == .orderedSame
    }) else { throw HelperError("invalid-input", "Action unavailable. Check listActions(id).") }
    try AX.perform(element, action)
  }
}
