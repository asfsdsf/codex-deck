import ApplicationServices
import XCTest
@testable import codex_deck_cu

final class ObservationTests: XCTestCase {
  func testStableIDAndDiff() throws {
    let item = AXUIElementCreateApplication(getpid())
    let a = try AppSnapshot(options: TreeOptions([:]), windowID: 1)
    let id = try XCTUnwrap(a.append(item, body: "old", parent: nil, depth: 0, previous: nil))
    let b = try AppSnapshot(options: TreeOptions([:]), windowID: 1)
    XCTAssertEqual(b.append(AXUIElementCreateApplication(getpid()), body: "new", parent: nil, depth: 0, previous: a), id)
    XCTAssertEqual(b.render(previous: a, showDiff: true), "~ [\(id)] new")
    XCTAssertEqual(b.render(previous: b, showDiff: true), "No changes")
    XCTAssertThrowsError(try b.element("0"))
    let c = try AppSnapshot(options: TreeOptions(["maxDepth": 2]), windowID: 1)
    XCTAssertTrue(c.render(previous: b, showDiff: true).hasPrefix("Full tree"))
    b.truncated = true
    XCTAssertTrue(b.render(previous: a, showDiff: true).contains("truncated"))
  }

  func testLimits() throws {
    XCTAssertThrowsError(try TreeOptions(["maxDepth": 0]))
    XCTAssertThrowsError(try TreeOptions(["maxElements": 10001]))
    XCTAssertThrowsError(try TreeOptions(["maxDepth": true]))
    XCTAssertEqual(try TreeOptions(["maxDepth": 1]).maxDepth, 1)
  }

  func testStructuralEdits() {
    func row(_ id: String, after: String? = nil) -> TreeRow {
      TreeRow(id: id, parent: nil, after: after, body: id, depth: 0)
    }
    XCTAssertEqual(TreeRow.changes(from: [row("a"), row("b", after: "a")], to: [row("b"), row("c", after: "b")]),
                   ["- [a]", "> [b] first under [root]", "+ [c] after [b] c"])
  }
}
