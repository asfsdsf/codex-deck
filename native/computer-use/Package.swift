// swift-tools-version:5.9
import PackageDescription

// Codex Deck Computer Use: the macOS helper that lets Codex read app UIs and
// click, type and scroll in them. One binary, several modes (see CLI.swift):
// a background service that holds the macOS permissions and draws the cursor
// overlay, a stdio MCP server that Codex launches, and small CLI commands the
// Codex Deck settings page uses.
let package = Package(
  name: "CodexDeckComputerUse",
  platforms: [.macOS(.v14)],
  targets: [
    .executableTarget(
      name: "codex-deck-cu",
      path: "Sources/CodexDeckCU",
      exclude: ["Runtime"]
    ),
    .testTarget(name: "ComputerUseTests", dependencies: ["codex-deck-cu"], path: "Tests", exclude: ["mcp.mjs"])
  ]
)
