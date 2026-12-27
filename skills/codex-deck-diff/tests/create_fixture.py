"""Create an isolated, realistic tour for browser smoke tests."""

import argparse
import json
from pathlib import Path

from test_builder import SKILL, build, capture, files_of, git, manifest_for, render


def create(directory, omit_source=False):
    repo = directory / "repo"
    repo.mkdir(parents=True, exist_ok=True)
    git(repo, "init", "--quiet", "--initial-branch=main")
    git(repo, "config", "user.email", "fixture@example.test")
    git(repo, "config", "user.name", "Fixture")
    git(repo, "config", "core.autocrlf", "false")
    lines = ["from helper import Token\n"] + [f"value_{i} = {i}\n" for i in range(2, 141)]
    (repo / "main.py").write_bytes("".join(lines).encode("utf-8"))
    (repo / "helper.py").write_bytes("class Base:\n    pass\n\nclass Token(Base):\n    pass\n".encode("utf-8"))
    (repo / "removed.txt").write_bytes("Old response\n".encode("utf-8"))
    (repo / "old-name.txt").write_bytes("Renamed contents\n".encode("utf-8"))
    git(repo, "add", ".")
    git(repo, "commit", "--quiet", "-m", "Initial fixture")
    lines[9] = "limit = 10\n"
    lines[65] = "result = Token()\n"
    (repo / "main.py").write_bytes("".join(lines).encode("utf-8"))
    (repo / "response.txt").write_bytes("The response now carries a token.\n".encode("utf-8"))
    (repo / "removed.txt").unlink()
    (repo / "old-name.txt").rename(repo / "new-name.txt")
    snapshot = capture(repo, omit_source=omit_source)
    manifest = manifest_for(snapshot)
    manifest.update(title="Return a typed search response", overview="Follow the changed request through its result type and response.")
    order = {"main.py": 0, "response.txt": 1, "removed.txt": 2, "new-name.txt": 3}
    manifest["steps"].sort(key=lambda s: order[s["file"]])
    for index, step in enumerate(manifest["steps"]):
        step["id"] = f"step-{index}"
        step.pop("transition", None)
        if index < len(manifest["steps"]) - 1:
            step["transition"] = dict(to=f"step-{index + 1}", basis="reading")
    first = manifest["steps"][0]
    first.update(title="Apply the limit and return a Token", heading="The result now has an explicit type",
                 why="The request now uses a limit and returns a Token. Follow these two changes, then read how the response uses the result.",
                 notes=[dict(title="Set the limit", start=10, end=10, text="The request uses a limit of ten results."),
                        dict(title="Return a Token", start=66, end=66, text="The result is constructed as a Token, which derives from Base.")],
                 reference=dict(path="helper.py", start=4, end=5, label="Existing Token type", text="The result type already inherits shared behavior from Base."))
    first["transition"] = dict(to="step-1", basis="source", evidence=[
        dict(path="main.py", side="right", start=66, end=66, text="The request constructs the typed result.")])
    manifest["definitions"] = {
        "Token": dict(path="helper.py", name="Token", start=4, end=5, description="The typed response result; inherits Base."),
        "Base": dict(path="helper.py", name="Base", start=1, end=2, description="Shared behavior for response types.")}
    manifest["pythonSymbols"] = {"main.py": {"Token": "Token"}, "helper.py": {"Base": "Base"}}
    snapshot["files"] = files_of(snapshot)
    (directory / "snapshot.json").write_bytes(json.dumps(snapshot, indent=2).encode("utf-8"))
    (directory / "guide.json").write_bytes(json.dumps(manifest, indent=2).encode("utf-8"))
    data = build(repo, manifest, snapshot)
    (directory / "diff-tour.html").write_bytes(render((SKILL / "assets/guide.html").read_text(encoding="utf-8"), data).encode("utf-8"))
    return directory / "diff-tour.html"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--omit-source", action="store_true")
    args = parser.parse_args()
    print(create(args.output.resolve(), args.omit_source))
