import Darwin
import Foundation

/// Newline-delimited JSON over a Unix domain socket that only this user can
/// open (0600 in a 0700 directory). Requests are `{id, method, params}`;
/// replies are `{id, result}` or `{id, error: {code, message}}`.
enum UnixSocket {
  static func address(_ path: String) -> sockaddr_un? {
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let bytes = Array(path.utf8CString)
    let capacity = MemoryLayout.size(ofValue: address.sun_path)
    guard bytes.count <= capacity else { return nil }
    withUnsafeMutableBytes(of: &address.sun_path) { raw in
      raw.copyBytes(from: bytes.map { UInt8(bitPattern: $0) })
    }
    return address
  }

  static func connect(_ path: String) -> Int32? {
    guard var address = address(path) else { return nil }
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { return nil }
    var noSigPipe: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
    let result = withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
      }
    }
    if result != 0 {
      close(fd)
      return nil
    }
    return fd
  }

  static func writeAll(_ fd: Int32, _ data: Data) -> Bool {
    var offset = 0
    return data.withUnsafeBytes { raw -> Bool in
      guard let base = raw.baseAddress else { return true }
      while offset < data.count {
        let written = Darwin.write(fd, base.advanced(by: offset), data.count - offset)
        if written <= 0 {
          if written < 0 && errno == EINTR { continue }
          return false
        }
        offset += written
      }
      return true
    }
  }
}

/// Reads newline-terminated lines from a file descriptor.
final class LineReader {
  private let fd: Int32
  private var buffer = Data()

  init(fd: Int32) { self.fd = fd }

  func readLine() -> Data? {
    while true {
      if let newline = buffer.firstIndex(of: 0x0A) {
        let line = buffer[buffer.startIndex..<newline]
        buffer.removeSubrange(buffer.startIndex...newline)
        return Data(line)
      }
      var chunk = [UInt8](repeating: 0, count: 65536)
      let count = Darwin.read(fd, &chunk, chunk.count)
      if count < 0 && errno == EINTR { continue }
      if count <= 0 {
        if buffer.isEmpty { return nil }
        let rest = buffer
        buffer.removeAll()
        return rest
      }
      buffer.append(contentsOf: chunk[0..<count])
    }
  }
}

/// The service side. Each connection gets its own thread; replies to one
/// connection are serialized.
final class IPCServer {
  typealias Handler = (_ connection: UUID, _ method: String, _ params: JSONObject) throws -> Any

  private let path: String
  private let handler: Handler
  private let disconnected: (UUID) -> Void
  private var listener: Int32 = -1

  init(path: String, disconnected: @escaping (UUID) -> Void, handler: @escaping Handler) {
    self.path = path
    self.handler = handler
    self.disconnected = disconnected
  }

  func start() throws {
    unlink(path)
    guard var address = UnixSocket.address(path) else {
      throw HelperError("internal", "Socket path is too long: \(path)")
    }
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { throw HelperError("internal", "socket() failed: \(errno)") }
    let previousMask = umask(0o077)
    let bound = withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
      }
    }
    umask(previousMask)
    guard bound == 0 else {
      close(fd)
      throw HelperError("internal", "bind(\(path)) failed: \(errno)")
    }
    chmod(path, 0o600)
    guard listen(fd, 32) == 0 else {
      close(fd)
      throw HelperError("internal", "listen() failed: \(errno)")
    }
    listener = fd
    let thread = Thread { [weak self] in self?.acceptLoop() }
    thread.name = "ipc-accept"
    thread.start()
  }

  func stop() {
    if listener >= 0 { close(listener) }
    listener = -1
    unlink(path)
  }

  private func acceptLoop() {
    while listener >= 0 {
      let client = accept(listener, nil, nil)
      if client < 0 {
        if errno == EINTR { continue }
        if listener < 0 { return }
        continue
      }
      var noSigPipe: Int32 = 1
      setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
      let thread = Thread { [weak self] in self?.serve(client) }
      thread.name = "ipc-client"
      thread.start()
    }
  }

  private func serve(_ fd: Int32) {
    let connection = UUID()
    defer { close(fd); disconnected(connection) }
    let reader = LineReader(fd: fd)
    while let line = reader.readLine() {
      if line.isEmpty { continue }
      guard let request = JSON.decodeObject(line) else { continue }
      let id = request["id"] ?? NSNull()
      let method = request["method"] as? String ?? ""
      let params = request["params"] as? JSONObject ?? [:]
      var reply: JSONObject = ["id": id]
      do {
        reply["result"] = try handler(connection, method, params)
      } catch let error as HelperError {
        reply["error"] = ["code": error.code, "message": error.message]
      } catch {
        reply["error"] = ["code": "internal", "message": "\(error)"]
      }
      var data = JSON.encode(reply)
      data.append(0x0A)
      if !UnixSocket.writeAll(fd, data) { return }
    }
  }
}

/// A blocking client used by the MCP server and the CLI commands.
final class IPCClient {
  private let fd: Int32
  private let reader: LineReader
  private var nextId = 1
  private let lock = NSLock()

  private init(fd: Int32) {
    self.fd = fd
    self.reader = LineReader(fd: fd)
  }

  deinit { close(fd) }

  static func connect(path: String = Paths.socket) -> IPCClient? {
    guard let fd = UnixSocket.connect(path) else { return nil }
    return IPCClient(fd: fd)
  }

  func request(_ method: String, _ params: JSONObject = [:]) throws -> Any {
    lock.lock()
    defer { lock.unlock() }
    let id = nextId
    nextId += 1
    var data = JSON.encode(["id": id, "method": method, "params": params])
    data.append(0x0A)
    guard UnixSocket.writeAll(fd, data) else {
      throw HelperError("service-unavailable", "Lost the connection to the Computer Use service.")
    }
    while let line = reader.readLine() {
      guard let reply = JSON.decodeObject(line) else { continue }
      guard (reply["id"] as? Int) == id else { continue }
      if let error = reply["error"] as? JSONObject {
        throw HelperError(
          error["code"] as? String ?? "internal",
          error["message"] as? String ?? "The Computer Use service failed.")
      }
      return reply["result"] ?? NSNull()
    }
    throw HelperError("service-unavailable", "The Computer Use service closed the connection.")
  }
}
