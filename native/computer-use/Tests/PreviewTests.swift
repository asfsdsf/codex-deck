import XCTest
@testable import codex_deck_cu

final class PreviewTests: XCTestCase {
  func testLifetimeAndDismissal() {
    let a = UUID(), b = UUID()
    let keys = (1...4).map { PreviewKey(connection: a, surface: String($0)) }
    var list = PreviewList()
    for key in keys { XCTAssertTrue(list.touch(key)) }
    XCTAssertEqual(list.recent, Array(keys.dropFirst()))
    list.remove(keys[1], byUser: true)
    XCTAssertFalse(list.touch(keys[1]))
    let other = PreviewKey(connection: b, surface: keys[1].surface)
    XCTAssertTrue(list.touch(other))
    list.disconnect(a)
    XCTAssertEqual(list.recent, [other])
    list.remove(other)
    XCTAssertTrue(list.touch(other))
  }
}
