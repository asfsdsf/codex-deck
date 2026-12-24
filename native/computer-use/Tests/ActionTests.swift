import AppKit
import CoreGraphics
import XCTest
@testable import codex_deck_cu

final class ActionTests: XCTestCase {
  func testTextSelectionUsesUTF16AndContext() throws {
    let range = try ElementActions.range(in: "cat 😺cat!", params: ["text": "cat", "prefix": "😺", "suffix": "!"])
    XCTAssertEqual(range.location, 6)
    XCTAssertEqual(range.length, 3)
    XCTAssertThrowsError(try ElementActions.range(in: "x", params: ["text": "absent"]))
  }

  func testBackgroundEventsExplicitlySetModifierFlags() throws {
    let source = Input.eventSource(foreground: false)
    let plain = try Input.makeUnicodeEvents(units: Array("a".utf16), key: 0, shift: false, source: source)
    XCTAssertTrue(plain.down.flags.isEmpty)
    XCTAssertTrue(plain.up.flags.isEmpty)

    let upper = try Input.makeUnicodeEvents(units: Array("A".utf16), key: 0, shift: true, source: source)
    XCTAssertEqual(upper.down.flags, .maskShift)
    XCTAssertEqual(upper.up.flags, .maskShift)

    let withBase = try Input.makeUnicodeEvents(
      units: Array("a".utf16), key: 0, shift: false, source: source, baseFlags: .maskControl)
    XCTAssertEqual(withBase.down.flags, .maskControl)
    XCTAssertEqual(withBase.up.flags, .maskControl)

    let scroll = try Input.makeScrollEvent(
      at: CGPoint(x: 150, y: 80), local: CGPoint(x: 50, y: 40), dx: 0, dy: -3, pid: 123, windowID: 45)
    XCTAssertTrue(scroll.flags.isEmpty)
    XCTAssertEqual(scroll.getIntegerValueField(.eventTargetUnixProcessID), 123)
    XCTAssertEqual(scroll.getIntegerValueField(CGEventField(rawValue: 51)!), 45)

    let click = try Input.mouse(
      .leftMouseDown, at: CGPoint(x: 150, y: 80), local: CGPoint(x: 50, y: 40),
      button: .left, pid: 123, windowID: 45, flags: [], count: 1, foreground: false)
    XCTAssertTrue(click.flags.isEmpty)
    XCTAssertEqual(click.getIntegerValueField(.eventTargetUnixProcessID), 123)
    XCTAssertEqual(click.getIntegerValueField(CGEventField(rawValue: 51)!), 45)
    XCTAssertEqual(click.getIntegerValueField(.mouseEventWindowUnderMousePointer), 45)
    XCTAssertEqual(
      click.getIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent), 45)
  }

  func testStopMatchScopesEscToForegroundOrShortcut() {
    let selfPid: pid_t = 500
    // Helper's own synthesized Esc never triggers stop.
    XCTAssertFalse(StopMatch.shouldStop(
      keyCode: 53, modifiers: [], sourcePid: Int64(selfPid), selfPid: selfPid,
      bannerVisible: true, targetPid: 200, frontmostPid: 200, systemInput: true))
    // Plain Esc in another foreground app does NOT abort background work.
    XCTAssertFalse(StopMatch.shouldStop(
      keyCode: 53, modifiers: [], sourcePid: 0, selfPid: selfPid,
      bannerVisible: true, targetPid: 200, frontmostPid: 100, systemInput: false))
    // Control+Option+Esc stops even during background work.
    XCTAssertTrue(StopMatch.shouldStop(
      keyCode: 53, modifiers: [.control, .option], sourcePid: 0, selfPid: selfPid,
      bannerVisible: true, targetPid: 200, frontmostPid: 100, systemInput: false))
    // Plain Esc stops when Codex is operating on the frontmost app, using system input, or previewing.
    XCTAssertTrue(StopMatch.shouldStop(
      keyCode: 53, modifiers: [], sourcePid: 0, selfPid: selfPid,
      bannerVisible: true, targetPid: 200, frontmostPid: 200, systemInput: false))
    XCTAssertTrue(StopMatch.shouldStop(
      keyCode: 53, modifiers: [], sourcePid: 0, selfPid: selfPid,
      bannerVisible: true, targetPid: 200, frontmostPid: 100, systemInput: true))
    XCTAssertTrue(StopMatch.shouldStop(
      keyCode: 53, modifiers: [], sourcePid: 0, selfPid: selfPid,
      bannerVisible: true, targetPid: nil, frontmostPid: 100, systemInput: false))
    // Banner hidden never triggers stop.
    XCTAssertFalse(StopMatch.shouldStop(
      keyCode: 53, modifiers: [.control, .option], sourcePid: 0, selfPid: selfPid,
      bannerVisible: false, targetPid: 200, frontmostPid: 200, systemInput: true))
  }

  func testSystemInputRefusesUserHeldKeysAndButtons() throws {
    XCTAssertThrowsError(try Input.requireReleasedButtons(isPressed: { $0 == .left }))
    XCTAssertNoThrow(try Input.requireReleasedButtons(except: [.left], isPressed: { $0 == .left }))
    XCTAssertThrowsError(try Input.requireReleasedKeys([55, 0], isPressed: { $0 == 55 }))
    XCTAssertNoThrow(try Input.requireReleasedKeys([55, 0], except: [55], isPressed: { $0 == 55 }))
  }

  func testClipboardPasteRestoresOriginalAndPreservesConcurrentCopy() throws {
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    board.clearContents()
    board.setString("original", forType: .string)

    let paste = ClipboardPaste(pasteboard: board)
    var sawTransient = false
    var readText: String?
    try paste.perform(
      text: "pasted",
      format: "text",
      timeout: 1.0,
      checkBeforeDispatch: {},
      checkWhileWaiting: {},
      dispatch: {
        sawTransient = board.data(forType: ClipboardPaste.transientType) != nil
        readText = board.string(forType: .string)
      }
    )
    XCTAssertTrue(sawTransient)
    XCTAssertEqual(readText, "pasted")
    XCTAssertEqual(board.string(forType: .string), "original")

    // If the user copies something new while paste is in flight, do not overwrite it.
    XCTAssertThrowsError(try paste.perform(
      text: "pasted-2",
      format: "text",
      timeout: 0.2,
      checkBeforeDispatch: {},
      checkWhileWaiting: {},
      dispatch: {
        board.clearContents()
        board.setString("user-copy", forType: .string)
      }
    ))
    XCTAssertEqual(board.string(forType: .string), "user-copy")
  }
}
