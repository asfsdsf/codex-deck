import XCTest
@testable import codex_deck_cu

final class IdleChecksTests: XCTestCase {
  func testBusyAndQuietDesktop() throws {
    var time = 0.0
    let policy = IdlePolicy(quietForMs: 500, maxWaitMs: 1000, events: .keyboard)
    try DesktopActivity.wait(policy, check: {}, now: { time }, age: { scope in
      XCTAssertEqual(scope, .keyboard)
      return time
    }, sleep: { time += $0 })
    XCTAssertGreaterThanOrEqual(time, 0.5)
    XCTAssertLessThan(time, 0.6)

    time = 0
    XCTAssertThrowsError(try DesktopActivity.wait(policy, check: {}, now: { time }, age: { _ in 0 }, sleep: { time += $0 }))
    XCTAssertEqual(time, 1.0)
  }

  func testNilAgeIsTreatedAsQuiet() throws {
    var slept = 0.0
    let policy = IdlePolicy(quietForMs: 500, maxWaitMs: 1000, events: .all)
    try DesktopActivity.wait(policy, check: {}, now: { slept }, age: { _ in nil }, sleep: { slept += $0 })
    XCTAssertEqual(slept, 0.0)
  }

  func testOwnSystemPostWithinDeliverySlackIsIgnored() throws {
    var currentTime = 10.0
    var lastEventAt = 1.0
    let activity = DesktopActivity(
      now: { currentTime },
      secondsSince: { _ in currentTime - lastEventAt },
      deliver: { _ in
        // Simulate WindowServer processing our posted CGEvent 10ms later.
        lastEventAt = 10.01
      },
      postSlack: 0.03
    )
    let event = try XCTUnwrap(CGEvent(
      mouseEventSource: CGEventSource(stateID: .privateState),
      mouseType: .leftMouseDown,
      mouseCursorPosition: .zero,
      mouseButton: .left
    ))
    activity.post(event)
    currentTime = 10.02
    XCTAssertEqual(try XCTUnwrap(activity.age(.all)), 9.02, accuracy: 0.001)
    // A real user event after the post slack window resets activity immediately.
    lastEventAt = 10.05
    currentTime = 10.06
    XCTAssertEqual(try XCTUnwrap(activity.age(.all)), 0.01, accuracy: 0.001)
  }

  func testConfigurationAndLegacySettings() throws {
    let legacy = Data(#"{"computerUse":false,"browser":true,"showCursor":false}"#.utf8)
    let settings = try JSONDecoder().decode(HelperSettings.self, from: legacy)
    XCTAssertFalse(settings.computerUse)
    XCTAssertNil(settings.idleChecks)
    let checks = try IdleChecks.parse(["show": ["quietForMs": 0]], updating: IdleChecks())
    XCTAssertEqual(checks.show.quietForMs, 0)
    XCTAssertEqual(checks.show.maxWaitMs, 2000)
    XCTAssertEqual(checks.activate, IdleChecks().activate)
    XCTAssertNil(checks.policy(.getState, [:]))
    XCTAssertNil(checks.policy(.sendKeyEvent, ["useSystemInput": true, "direction": "up"]))
    XCTAssertEqual(checks.policy(.pressKey, ["useSystemInput": true, "direction": "up"]), checks.systemInput)
    XCTAssertEqual(checks.policy(.drag, ["useSystemInput": true]), IdleChecks().systemInput)
    XCTAssertThrowsError(try IdleChecks.parse(["show": ["events": "invalid"]], updating: checks))
  }
}
