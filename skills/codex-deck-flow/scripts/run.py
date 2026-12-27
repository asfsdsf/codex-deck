#!/usr/bin/env python3
"""Native Python entry point for the public run.sh commands, including Windows."""

import os
import pathlib
import runpy
import subprocess
import sys


def main() -> int:
    if len(sys.argv) < 2:
        print("Usage: python run.py [command] [arguments]", file=sys.stderr)
        return 1
    directory = pathlib.Path(__file__).resolve().parent
    project = os.environ.get("CLAUDE_PROJECT_DIR") or str(pathlib.Path.cwd())
    command, *args = sys.argv[1:]
    if command == "trigger":
        # The daemon owns orchestration. This command only enqueues one request.
        subprocess.run(
            [sys.executable, str(directory / "daemon.py"), "start", "--project-root", project],
            stdout=subprocess.DEVNULL, check=True,
        )
        script = "daemon_send.py"
        args = ["--type", "enqueue-trigger", *args]
    elif command in ("daemon-start", "daemon-stop", "daemon-status"):
        script = "daemon.py"
        args = [command.split("-", 1)[1], "--project-root", project]
    elif command in ("daemon-send", "stop-workflow-processes"):
        script = "daemon_send.py"
        if command == "stop-workflow-processes":
            args = ["--type", command, *args]
    elif command == "session-state":
        script = "session_state.py"
    elif command in (
        "create", "resolve-workflow", "validate", "ready-tasks", "launch-task",
        "reconcile", "status", "show", "prompt", "merge", "backfill-registry",
    ):
        script = "workflow.py"
        args = ["render-scheduler-prompt" if command == "prompt" else command, *args]
    else:
        print(f"error: unknown command: {command}", file=sys.stderr)
        return 1

    sys.argv = [str(directory / script), *args]
    runpy.run_path(sys.argv[0], run_name="__main__")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
