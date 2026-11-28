/** A unified Git patch split into per-file blocks of numbered rows. */
export type DiffRowKind = "add" | "del" | "context" | "hunk" | "meta";

export interface DiffRow {
  kind: DiffRowKind;
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface DiffFile {
  path: string;
  /** The old path of a rename or copy. */
  oldPath?: string;
  tag: "new" | "deleted" | "renamed" | null;
  binary: boolean;
  additions: number;
  deletions: number;
  rows: DiffRow[];
}

/** Git quotes paths with unusual bytes in C style (`"a\tb"`). */
function unquote(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  const body = path.slice(1, -1);
  const bytes: number[] = [];
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index]!;
    if (char !== "\\") {
      bytes.push(...new TextEncoder().encode(char));
      continue;
    }
    const next = body[index + 1] ?? "";
    if (/[0-7]/.test(next)) {
      bytes.push(Number.parseInt(body.slice(index + 1, index + 4), 8));
      index += 3;
      continue;
    }
    const escapes: Record<string, number> = {
      n: 10,
      t: 9,
      r: 13,
      '"': 34,
      "\\": 92,
      a: 7,
      b: 8,
      f: 12,
      v: 11,
    };
    bytes.push(escapes[next] ?? next.charCodeAt(0));
    index += 1;
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function stripSide(path: string): string | null {
  const value = unquote(path.trim());
  if (value === "/dev/null") return null;
  return value.replace(/^[ab]\//, "");
}

function pathsFromHeader(line: string): { a?: string; b?: string } {
  const rest = line.slice("diff --git ".length);
  // Unquoted paths: `a/x b/x`. When both halves are equal the split is exact.
  const half = (rest.length - 1) / 2;
  if (Number.isInteger(half) && rest[half] === " ") {
    const a = rest.slice(0, half);
    const b = rest.slice(half + 1);
    if (a.replace(/^a\//, "") === b.replace(/^b\//, ""))
      return { a: stripSide(a) ?? undefined, b: stripSide(b) ?? undefined };
  }
  const match = /^("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)$/.exec(rest);
  if (!match) return {};
  return {
    a: stripSide(match[1]!) ?? undefined,
    b: stripSide(match[2]!) ?? undefined,
  };
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parseUnifiedDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let inHunk = false;
  let oldLine = 0;
  let newLine = 0;
  let minus: string | null | undefined;
  let plus: string | null | undefined;
  const finish = () => {
    if (!file) return;
    if (plus) file.path = plus;
    else if (minus) file.path = minus;
    if (minus && plus && minus !== plus && !file.oldPath) file.oldPath = minus;
    files.push(file);
    file = null;
  };
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const line of lines) {
    if (line.startsWith("diff --git ") || line.startsWith("diff --cc ")) {
      finish();
      const header = pathsFromHeader(line);
      file = {
        path: header.b ?? header.a ?? "",
        tag: null,
        binary: false,
        additions: 0,
        deletions: 0,
        rows: [],
      };
      inHunk = false;
      minus = undefined;
      plus = undefined;
      continue;
    }
    if (!file) continue;
    const current: DiffFile = file;
    const hunk = HUNK.exec(line);
    if (hunk) {
      inHunk = true;
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      current.rows.push({ kind: "hunk", text: line });
      continue;
    }
    if (!inHunk) {
      if (line.startsWith("new file mode")) current.tag = "new";
      else if (line.startsWith("deleted file mode")) current.tag = "deleted";
      else if (
        line.startsWith("rename from ") ||
        line.startsWith("copy from ")
      ) {
        current.oldPath = unquote(line.replace(/^(rename|copy) from /, ""));
        current.tag = "renamed";
      } else if (line.startsWith("rename to ") || line.startsWith("copy to "))
        current.path = unquote(line.replace(/^(rename|copy) to /, ""));
      else if (line.startsWith("Binary files ") || line === "GIT binary patch")
        current.binary = true;
      else if (line.startsWith("--- ")) minus = stripSide(line.slice(4));
      else if (line.startsWith("+++ ")) plus = stripSide(line.slice(4));
      continue;
    }
    if (line.startsWith("+")) {
      current.additions += 1;
      current.rows.push({
        kind: "add",
        text: line.slice(1),
        newLine: newLine++,
      });
    } else if (line.startsWith("-")) {
      current.deletions += 1;
      current.rows.push({
        kind: "del",
        text: line.slice(1),
        oldLine: oldLine++,
      });
    } else if (line.startsWith("\\")) {
      current.rows.push({ kind: "meta", text: line.slice(1).trim() });
    } else {
      current.rows.push({
        kind: "context",
        text: line.slice(1),
        oldLine: oldLine++,
        newLine: newLine++,
      });
    }
  }
  finish();
  return files;
}

export function diffTotals(files: readonly DiffFile[]): {
  additions: number;
  deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    additions += file.additions;
    deletions += file.deletions;
  }
  return { additions, deletions };
}
