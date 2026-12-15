import AppKit
import XCTest
@testable import codex_deck_cu

final class WindowsTests: XCTestCase {
  func testUnknownWindowNeverFallsBack() throws {
    XCTAssertNil(try WindowTarget.select(nil, from: []))
    XCTAssertThrowsError(try WindowTarget.select("12", from: []))
  }

  func testCoordinatesAreBoundToCaptureAndWindow() throws {
    let bounds = CGRect(x: 100, y: 40, width: 300, height: 200)
    let image = ImageMapping(origin: bounds.origin, scale: 2, width: 600, height: 400, windowID: 12)
    func point(_ frame: CGRect, _ id: CGWindowID, x: Double = 80) throws -> CGPoint {
      try NativeSession.point(x: x, y: 40, relative: false, frame: frame, image: image, number: id)
    }
    XCTAssertEqual(try point(bounds, 12), CGPoint(x: 140, y: 60))
    XCTAssertThrowsError(try point(bounds, 13))
    XCTAssertThrowsError(try point(bounds.offsetBy(dx: 1, dy: 0), 12))
    XCTAssertThrowsError(try point(bounds, 12, x: 600))
    XCTAssertThrowsError(try point(bounds.insetBy(dx: 0, dy: 20), 12))
    XCTAssertEqual(try NativeSession.point(x: 500, y: 500, relative: true, frame: bounds, image: nil, number: 12),
                   CGPoint(x: 250, y: 140))
  }
}
