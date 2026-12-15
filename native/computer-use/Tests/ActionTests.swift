import XCTest
@testable import codex_deck_cu

final class ActionTests: XCTestCase {
  func testTextSelectionUsesUTF16AndContext() throws {
    let range = try ElementActions.range(in: "cat 😺cat!", params: ["text": "cat", "prefix": "😺", "suffix": "!"])
    XCTAssertEqual(range.location, 6)
    XCTAssertEqual(range.length, 3)
    XCTAssertThrowsError(try ElementActions.range(in: "x", params: ["text": "absent"]))
  }
}
