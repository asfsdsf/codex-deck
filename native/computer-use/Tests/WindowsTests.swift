import AppKit
import XCTest
@testable import codex_deck_cu

final class WindowsTests: XCTestCase {
  func testUnknownWindowNeverFallsBack() throws {
    XCTAssertNil(try SurfaceStore().select(nil, from: []))
    XCTAssertThrowsError(try SurfaceStore().select("12", from: []))
  }

  func testIndependentSurfacesAndLifetime() throws {
    let a = WindowTarget(element: AXUIElementCreateApplication(111), frame: .zero, number: 10)
    let b = WindowTarget(element: AXUIElementCreateApplication(222), frame: .zero, number: 20)
    let first = SurfaceStore(), otherClient = SurfaceStore()
    first.refresh([a, b])
    otherClient.refresh([a, b])
    let id = first.state(a).id
    first.state(a).pointer = CGPoint(x: 1, y: 2)
    first.state(b).pointer = CGPoint(x: 3, y: 4)
    first.refresh([b, a])
    XCTAssertEqual(try first.select(id, from: [b, a])?.number, 10)
    XCTAssertEqual(first.state(a).pointer?.x, 1)
    XCTAssertEqual(first.state(b).pointer?.x, 3)
    XCTAssertNil(first.state(nil).pointer)
    XCTAssertThrowsError(try otherClient.select(id, from: [a, b]))
    first.refresh([b])
    first.refresh([a, b])
    XCTAssertThrowsError(try first.select(id, from: [a, b]))
    XCTAssertNil(first.state(a).pointer)
    XCTAssertEqual(first.state(b).pointer?.x, 3)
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
    let window = WindowTarget(element: AXUIElementCreateApplication(111), frame: bounds, number: 12)
    XCTAssertEqual(window.localPoint(CGPoint(x: 140, y: 60)), CGPoint(x: 40, y: 20))
  }

  func testBackgroundKeyboardFocusPolicy() throws {
    // Background app with matching main/focused window is allowed.
    XCTAssertNoThrow(try WindowFocusPolicy.checkKeyboardTarget(
      appTerminated: false, appActive: false, system: false,
      hasSelectedWindow: true, selectedMinimized: false,
      hasActiveWindow: true, selectedMatchesActive: true, visibleWindowCount: 2))
    // Background app omitting AXFocusedWindow/AXMainWindow with one visible window is allowed.
    XCTAssertNoThrow(try WindowFocusPolicy.checkKeyboardTarget(
      appTerminated: false, appActive: false, system: false,
      hasSelectedWindow: true, selectedMinimized: false,
      hasActiveWindow: false, selectedMatchesActive: false, visibleWindowCount: 1))
    // Background app omitting active window with multiple visible windows is rejected.
    XCTAssertThrowsError(try WindowFocusPolicy.checkKeyboardTarget(
      appTerminated: false, appActive: false, system: false,
      hasSelectedWindow: true, selectedMinimized: false,
      hasActiveWindow: false, selectedMatchesActive: false, visibleWindowCount: 2))
    // Mismatched document in same app is rejected.
    XCTAssertThrowsError(try WindowFocusPolicy.checkKeyboardTarget(
      appTerminated: false, appActive: false, system: false,
      hasSelectedWindow: true, selectedMinimized: false,
      hasActiveWindow: true, selectedMatchesActive: false, visibleWindowCount: 2))
    // Minimized window is rejected.
    XCTAssertThrowsError(try WindowFocusPolicy.checkKeyboardTarget(
      appTerminated: false, appActive: false, system: false,
      hasSelectedWindow: true, selectedMinimized: true,
      hasActiveWindow: true, selectedMatchesActive: true, visibleWindowCount: 1))
    // System keyboard input still requires the app to be frontmost.
    XCTAssertThrowsError(try WindowFocusPolicy.checkKeyboardTarget(
      appTerminated: false, appActive: false, system: true,
      hasSelectedWindow: true, selectedMinimized: false,
      hasActiveWindow: true, selectedMatchesActive: true, visibleWindowCount: 1))
  }
}
