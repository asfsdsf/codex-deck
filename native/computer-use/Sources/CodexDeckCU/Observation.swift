import ApplicationServices
import Foundation

struct TreeOptions: Equatable {
  let maxDepth: Int
  let maxElements: Int
  let includeMenus: Bool
  let details: Bool

  init(_ p: JSONObject) throws {
    maxDepth = try p.integer("maxDepth", default: 45, range: 1...100)
    maxElements = try p.integer("maxElements", default: 700, range: 1...10000)
    includeMenus = p.bool("includeMenus") ?? false
    details = p.bool("details") ?? false
  }
}

/// Identity follows the accessibility object across insertions and reordering.
/// The reverse map is retained for one generation only.
struct ElementIdentity: Hashable {
  let element: AXUIElement
  static func == (lhs: Self, rhs: Self) -> Bool { CFEqual(lhs.element, rhs.element) }
  func hash(into hasher: inout Hasher) { hasher.combine(CFHash(element)) }
}

struct TreeRow: Equatable {
  let id: String
  let parent: String?
  let after: String?
  let body: String
  let depth: Int
  var position: String { after.map { "after [\($0)]" } ?? "first under [\(parent ?? "root")]" }

  static func changes(from previous: [Self], to current: [Self]) -> [String] {
    let old = Dictionary(uniqueKeysWithValues: previous.map { ($0.id, $0) })
    let stillPresent = Set(current.map(\.id))
    var edits = previous.reversed().compactMap { stillPresent.contains($0.id) ? nil : "- [\($0.id)]" }
    for row in current {
      guard let before = old[row.id] else {
        edits.append("+ [\(row.id)] \(row.position) \(row.body)")
        continue
      }
      if row.parent != before.parent || row.after != before.after {
        edits.append("> [\(row.id)] \(row.position)")
      }
      if row.body != before.body { edits.append("~ [\(row.id)] \(row.body)") }
    }
    return edits
  }
}

final class AppSnapshot {
  let id = UUID().uuidString
  let options: TreeOptions
  let windowID: CGWindowID?
  private var elements = [String: AXUIElement]()
  private var identities = [ElementIdentity: String]()
  private var lastChild = [String?: String]()
  private var rows = [TreeRow]()
  var truncated = false

  init(options: TreeOptions, windowID: CGWindowID?) {
    self.options = options
    self.windowID = windowID
  }

  func append(_ element: AXUIElement, body: String, parent: String?, depth: Int, previous: AppSnapshot?) -> String? {
    let key = ElementIdentity(element: element)
    guard identities[key] == nil else { return nil }
    let id = previous?.identities[key] ?? "e" + UUID().uuidString.prefix(12).lowercased()
    identities[key] = id
    elements[id] = element
    rows.append(TreeRow(id: id, parent: parent, after: lastChild[parent], body: body, depth: depth))
    lastChild[parent] = id
    return id
  }

  func element(_ id: String) throws -> AXUIElement {
    guard let element = elements[id] else {
      throw HelperError("stale", "Unknown element ID. Read getAccessibilityTree() on this surface again.")
    }
    return element
  }

  func render(previous: AppSnapshot?, showDiff: Bool) -> String {
    if showDiff, let previous, previous.options == options, previous.windowID == windowID,
       !previous.truncated, !truncated {
      let changes = TreeRow.changes(from: previous.rows, to: rows)
      return changes.isEmpty ? "No changes" : changes.joined(separator: "\n")
    }
    let header = "Full tree (\(rows.count) elements\(truncated ? ", truncated" : ""))"
    return ([header] + rows.map { String(repeating: "  ", count: $0.depth) + "[\($0.id)] \($0.body)" }).joined(separator: "\n")
  }
}
