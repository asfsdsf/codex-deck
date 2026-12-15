import XCTest
@testable import codex_deck_cu

final class ProgramTests: XCTestCase {
  func testCatalog() {
    XCTAssertEqual(ToolCatalog.definitions.compactMap { $0.string("name") },
                   ["cua_get_api_reference", "cua_run_code", "cua_reset"])
    XCTAssertEqual(NativeMethod.allCases.count, 25)
  }
}
