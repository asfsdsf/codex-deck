# Windows computer-use tests

Run on an unlocked Windows 11 desktop with repository dependencies installed.

`powershell.exe -NoProfile -File tests/native/windows-computer-use.ps1`

Use `-Entry <absolute entry.mjs path> -Node <absolute node.exe path>` to test a portable package. Add `-DirectExecutable` to test direct executable selection in place of the AppsFolder launch path.

The test creates a random temporary WinForms app and Start menu shortcut. It approves only local consent dialogs displaying that app's exact random path. It exercises catalog discovery and launch, Windows Graphics Capture, physical screenshot coordinates, Unicode, UI Automation actions and notifications, bounded event overflow, dragging, scrolling, input-activity waits, remembered consent, executable-change reapproval, revocation, one-time consent and denial. The fixture injects harmless pointer movement to test user-activity detection. Run it while the desktop is free for testing.

The script removes its shortcut, closes its own fixture processes and revokes only its fixture's permissions. Logs and the window screenshot remain in the printed temporary folder. It leaves personal apps, Deck homes and unrelated permissions intact.
