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

  func testStreamSize() {
    XCTAssertTrue(PreviewGeometry.streamSize(for: CGSize(width: 230, height: 408), pixelScale: 2) == (460, 816))
    XCTAssertTrue(PreviewGeometry.streamSize(for: CGSize(width: 1168, height: 804), pixelScale: 2) == (1080, 743))
    // A display with one pixel per point: no larger than the window itself.
    XCTAssertTrue(PreviewGeometry.streamSize(for: CGSize(width: 360, height: 260), pixelScale: 1) == (360, 260))
  }

  func testWindowOnAOneTimesDisplayFillsAQuarter() throws {
    // Set up for 2 pixels per point (720x520), but drawn at 1.
    let content = try XCTUnwrap(PreviewGeometry.content(
      rect: CGRect(x: 0, y: 0, width: 360, height: 260), contentScale: 1, scaleFactor: 1,
      buffer: CGSize(width: 720, height: 520)))
    XCTAssertEqual(content.window, CGSize(width: 360, height: 260))
    XCTAssertEqual(content.crop, CGRect(x: 0, y: 0, width: 0.5, height: 0.5))
  }

  // Frame info as ScreenCaptureKit reported it for a window set up at
  // 600x432 points (a 1080x777 buffer, 2 pixels per point).
  private let buffer = CGSize(width: 1080, height: 777)

  func testWindowFillingTheBuffer() throws {
    let content = try XCTUnwrap(PreviewGeometry.content(
      rect: CGRect(x: 0, y: 0, width: 540, height: 388.8), contentScale: 0.9, scaleFactor: 2, buffer: buffer))
    XCTAssertEqual(content.window.width, 600, accuracy: 0.01)
    XCTAssertEqual(content.window.height, 432, accuracy: 0.01)
    XCTAssertEqual(content.crop.width, 1, accuracy: 0.01)
    XCTAssertEqual(content.crop.height, 1, accuracy: 0.01)
  }

  func testNarrowerWindowStaysInTheTopLeftCorner() throws {
    // Shrunk to 400 points wide: drawn at the old scale, black on the right.
    let content = try XCTUnwrap(PreviewGeometry.content(
      rect: CGRect(x: 0, y: 0, width: 360, height: 388.8), contentScale: 0.9, scaleFactor: 2, buffer: buffer))
    XCTAssertEqual(content.window.width, 400, accuracy: 0.01)
    XCTAssertEqual(content.window.height, 432, accuracy: 0.01)
    XCTAssertEqual(content.crop.minX, 0)
    XCTAssertEqual(content.crop.minY, 0)
    XCTAssertEqual(content.crop.width, 2.0 / 3, accuracy: 0.01)
    XCTAssertEqual(content.crop.height, 1, accuracy: 0.01)
    XCTAssertTrue(PreviewGeometry.differs(content.window, CGSize(width: 600, height: 432)))
  }

  func testWiderWindowIsFittedIn() throws {
    // Widened to 900 points: scaled down to fit, black below.
    let content = try XCTUnwrap(PreviewGeometry.content(
      rect: CGRect(x: 0, y: 0, width: 540, height: 259.2), contentScale: 0.6, scaleFactor: 2, buffer: buffer))
    XCTAssertEqual(content.window.width, 900, accuracy: 0.01)
    XCTAssertEqual(content.window.height, 432, accuracy: 0.01)
    XCTAssertEqual(content.crop.width, 1, accuracy: 0.01)
    XCTAssertEqual(content.crop.height, 2.0 / 3, accuracy: 0.01)
  }

  func testPanelKeepsItsBottomRightCornerOnScreen() {
    let area = CGRect(x: 0, y: 0, width: 1920, height: 1000)
    let current = CGRect(x: 1500, y: 18, width: 400, height: 250)
    XCTAssertEqual(PreviewGeometry.frame(size: CGSize(width: 800, height: 500), keepingBottomRightOf: current, in: area),
                   CGRect(x: 1100, y: 18, width: 800, height: 500))
    // Near the top-left corner, growing would leave the screen.
    let corner = CGRect(x: 0, y: 900, width: 200, height: 100)
    XCTAssertEqual(PreviewGeometry.frame(size: CGSize(width: 400, height: 200), keepingBottomRightOf: corner, in: area),
                   CGRect(x: 0, y: 800, width: 400, height: 200))
  }

  func testUnusableFrameInfo() {
    XCTAssertNil(PreviewGeometry.content(rect: .zero, contentScale: 1, scaleFactor: 2, buffer: buffer))
    XCTAssertNil(PreviewGeometry.content(
      rect: CGRect(x: 0, y: 0, width: 10, height: 10), contentScale: 0, scaleFactor: 2, buffer: buffer))
    XCTAssertFalse(PreviewGeometry.differs(CGSize(width: 1168, height: 804), CGSize(width: 1167.6, height: 804.4)))
  }
}
