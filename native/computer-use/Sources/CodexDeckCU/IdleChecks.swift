import CoreGraphics
import Foundation

struct IdlePolicy: Codable, Equatable {
  enum Events: String, Codable, CaseIterable, Identifiable {
    case keyboard, all
    var id: Self { self }
  }
  var quietForMs: Int
  var maxWaitMs: Int
  var events: Events
}

struct IdleChecks: Codable, Equatable {
  var show = IdlePolicy(quietForMs: 500, maxWaitMs: 2000, events: .keyboard)
  var activate = IdlePolicy(quietForMs: 1000, maxWaitMs: 4000, events: .keyboard)
  var systemInput = IdlePolicy(quietForMs: 500, maxWaitMs: 1000, events: .all)

  static func parse(_ input: JSONObject, updating current: Self) throws -> Self {
    var next = current
    for (name, key) in [("show", \Self.show), ("activate", \Self.activate), ("systemInput", \Self.systemInput)] {
      guard let raw = input[name] else { continue }
      guard let row = raw as? JSONObject else { throw HelperError("invalid-input", "Expected a policy object for \(name).") }
      var policy = current[keyPath: key]
      policy.quietForMs = try row.integer("quietForMs", default: policy.quietForMs, range: 0...10000)
      policy.maxWaitMs = try row.integer("maxWaitMs", default: policy.maxWaitMs, range: 0...30000)
      if let raw = row["events"] {
        guard let name = raw as? String, let events = IdlePolicy.Events(rawValue: name) else {
          throw HelperError("invalid-input", "events must be keyboard or all.")
        }
        policy.events = events
      }
      next[keyPath: key] = policy
    }
    return next
  }

  func policy(_ method: NativeMethod, _ params: JSONObject) -> IdlePolicy? {
    switch method {
    case .show: return show
    case .activate: return activate
    case .pressKey, .sendKeyEvent, .toggleMouse, .click, .drag, .mouseMove:
      let release = (method == .sendKeyEvent || method == .toggleMouse) && params.string("direction") == "up"
      return params.bool("useSystemInput") == true && !release ? systemInput : nil
    default: return nil
    }
  }
}

/// Quartz reports both real HID input and our own system posts. Remember the
/// last sampled user input before each post so consecutive operations do not
/// wait on the helper's own events.
final class DesktopActivity {
  static let shared = DesktopActivity()
  private static let any = CGEventType(rawValue: UInt32.max)!
  private static let keys: [CGEventType] = [.keyDown, .keyUp, .flagsChanged]
  private let lock = NSLock()
  private let now: () -> TimeInterval
  private let secondsSince: (CGEventType) -> TimeInterval
  private let deliver: (CGEvent) -> Void
  private let postSlack: TimeInterval
  private var posts: [CGEventType: (until: TimeInterval, user: TimeInterval?)] = [:]

  init(
    now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
    secondsSince: @escaping (CGEventType) -> TimeInterval = { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) },
    deliver: @escaping (CGEvent) -> Void = { $0.post(tap: .cghidEventTap) },
    postSlack: TimeInterval = 0.03
  ) {
    self.now = now
    self.secondsSince = secondsSince
    self.deliver = deliver
    self.postSlack = postSlack
  }

  private func userTime(_ type: CGEventType) -> TimeInterval? {
    let sampled = now()
    let age = secondsSince(type)
    guard age >= 0, age.isFinite else { return nil }
    let at = sampled - age
    if let post = posts[type], at <= post.until { return post.user }
    return at
  }

  func post(_ event: CGEvent) {
    lock.lock()
    defer { lock.unlock() }
    let types = Self.keys.contains(event.type) ? [Self.any, event.type] : [Self.any]
    let before = types.map(userTime)
    event.timestamp = DispatchTime.now().uptimeNanoseconds
    deliver(event)
    // WindowServer updates HID idle timers asynchronously after post(tap:), so
    // allow a short delivery margin so our own event is not misread as user input.
    let until = now() + postSlack
    for (type, time) in zip(types, before) { posts[type] = (until, time) }
  }

  func age(_ scope: IdlePolicy.Events) -> TimeInterval? {
    lock.lock()
    defer { lock.unlock() }
    let times = (scope == .all ? [Self.any] : Self.keys).compactMap(userTime)
    return times.max().map { now() - $0 }
  }

  static func wait(_ policy: IdlePolicy, check: () throws -> Void,
                   now: () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
                   age: (IdlePolicy.Events) -> TimeInterval? = DesktopActivity.shared.age,
                   sleep: (TimeInterval) -> Void = Thread.sleep(forTimeInterval:)) throws {
    let end = now() + Double(policy.maxWaitMs) / 1000
    let quiet = Double(policy.quietForMs) / 1000
    while true {
      try check()
      if quiet == 0 { return }
      // `nil` means no observed user input (for example before the first user
      // event or when only our own posts occurred), so treat it as quiet.
      guard let elapsed = age(policy.events), elapsed < quiet else { return }
      let remaining = end - now()
      guard remaining > 0 else { throw HelperError("user-active", "Desktop is active. Ask the user to pause before trying again.") }
      sleep(min(remaining, 0.05))
    }
  }
}
