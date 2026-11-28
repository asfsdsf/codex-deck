// Source-control grouping adapted from dsh-better-sidebar's change-tree.ts and
// GitLens.tsx (MIT, see web/components/deepseek/LICENSE.better-sidebar).
import type { SessionGitChange, SessionGitLineCounts } from "@codex-deck/api";

export type ChangeTone =
  | "modified"
  | "added"
  | "deleted"
  | "untracked"
  | "renamed"
  | "conflict";

export interface ChangeStatus {
  letter: string;
  tone: ChangeTone;
  staged: boolean;
  unstaged: boolean;
}

function toneOfLetter(letter: string): ChangeTone | undefined {
  switch (letter) {
    case "M":
    case "T":
      return "modified";
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "R":
    case "C":
      return "renamed";
    case "U":
      return "conflict";
    default:
      return undefined;
  }
}

/** One porcelain XY pair as a row status. Untracked `??` shows `U`, since a
 * blank index letter would say nothing. */
export function statusOfXY(xy: string): ChangeStatus | undefined {
  if (xy === "??")
    return { letter: "U", tone: "untracked", staged: false, unstaged: true };
  if (xy.length < 2 || xy === "!!") return undefined;
  const x = xy[0]!;
  const y = xy[1]!;
  if (x === " " && y === " ") return undefined;
  const staged = x !== " " && x !== "?";
  const unstaged = y !== " " && y !== "?";
  const conflict =
    x === "U" ||
    y === "U" ||
    (x === "A" && y === "A") ||
    (x === "D" && y === "D");
  const letter = staged ? x : y;
  return {
    letter,
    tone: conflict ? "conflict" : (toneOfLetter(letter) ?? "modified"),
    staged,
    unstaged,
  };
}

export function xyOf(change: SessionGitChange): string {
  return `${change.indexStatus}${change.worktreeStatus}`;
}

export interface ChangeFileNode {
  kind: "file";
  name: string;
  path: string;
  status: ChangeStatus;
  counts?: SessionGitLineCounts;
  untracked: boolean;
}

export interface ChangeDirNode {
  kind: "dir";
  /** A compressed single-child chain reads as one `a/b/c` label. */
  name: string;
  path: string;
  children: ChangeNode[];
  changes: number;
}

export type ChangeNode = ChangeFileNode | ChangeDirNode;

interface DirDraft {
  name: string;
  path: string;
  dirs: Map<string, DirDraft>;
  files: ChangeFileNode[];
}

function compareNames(left: string, right: string): number {
  const collated = left.localeCompare(right, "en", { sensitivity: "base" });
  if (collated !== 0) return collated;
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function compareNodes(left: ChangeNode, right: ChangeNode): number {
  if (left.kind !== right.kind) return left.kind === "dir" ? -1 : 1;
  return compareNames(left.name, right.name);
}

function countFiles(nodes: ChangeNode[]): number {
  let count = 0;
  for (const node of nodes) count += node.kind === "dir" ? node.changes : 1;
  return count;
}

function finishDir(draft: DirDraft): ChangeDirNode {
  let name = draft.name;
  let current = draft;
  while (current.files.length === 0 && current.dirs.size === 1) {
    const only = [...current.dirs.values()][0]!;
    name = `${name}/${only.name}`;
    current = only;
  }
  const children = finishChildren(current);
  return {
    kind: "dir",
    name,
    path: current.path,
    children,
    changes: countFiles(children),
  };
}

function finishChildren(draft: DirDraft): ChangeNode[] {
  const nodes: ChangeNode[] = [];
  for (const child of draft.dirs.values()) nodes.push(finishDir(child));
  nodes.push(...draft.files);
  nodes.sort(compareNodes);
  return nodes;
}

export type ChangeSide = "staged" | "unstaged" | "merge";

/** One group's rows as a directory tree, read from one side of each entry. */
export function buildChangeTree(
  changes: readonly SessionGitChange[],
  side: ChangeSide,
): ChangeNode[] {
  const root: DirDraft = { name: "", path: "", dirs: new Map(), files: [] };
  const seen = new Set<string>();
  for (const change of changes) {
    const xy =
      side === "merge" || change.untracked
        ? xyOf(change)
        : side === "staged"
          ? `${change.indexStatus} `
          : ` ${change.worktreeStatus}`;
    const status = statusOfXY(xy);
    if (!status) continue;
    const segments = change.path
      .replace(/\\/g, "/")
      .split("/")
      .filter((segment) => segment !== "" && segment !== ".");
    if (segments.length === 0) continue;
    const normalized = segments.join("/");
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    let at = root;
    for (let index = 0; index < segments.length - 1; index += 1) {
      const name = segments[index]!;
      let next = at.dirs.get(name);
      if (!next) {
        next = {
          name,
          path: segments.slice(0, index + 1).join("/"),
          dirs: new Map(),
          files: [],
        };
        at.dirs.set(name, next);
      }
      at = next;
    }
    const counts =
      side === "staged"
        ? change.stagedCounts
        : side === "unstaged"
          ? change.unstagedCounts
          : undefined;
    at.files.push({
      kind: "file",
      name: segments[segments.length - 1]!,
      path: change.path,
      status,
      untracked: change.untracked,
      ...(counts ? { counts } : {}),
    });
  }
  return finishChildren(root);
}

export function sumLineCounts(nodes: readonly ChangeNode[]): {
  additions: number;
  deletions: number;
  files: number;
} {
  const totals = { additions: 0, deletions: 0, files: 0 };
  for (const node of nodes) {
    if (node.kind === "dir") {
      const inner = sumLineCounts(node.children);
      totals.additions += inner.additions;
      totals.deletions += inner.deletions;
      totals.files += inner.files;
      continue;
    }
    if (!node.counts || !("additions" in node.counts)) continue;
    if (node.counts.additions === 0 && node.counts.deletions === 0) continue;
    totals.additions += node.counts.additions;
    totals.deletions += node.counts.deletions;
    totals.files += 1;
  }
  return totals;
}

/** Every file path below a node, for a directory row's stage action. */
export function filePathsOf(node: ChangeNode): string[] {
  return node.kind === "file"
    ? [node.path]
    : node.children.flatMap(filePathsOf);
}

/** Conflicts go to Merge Changes; a file changed on both sides (`MM`) is
 * listed under both Staged Changes and Changes. */
export function splitChanges(changes: readonly SessionGitChange[]): {
  merge: SessionGitChange[];
  staged: SessionGitChange[];
  unstaged: SessionGitChange[];
} {
  const merge: SessionGitChange[] = [];
  const staged: SessionGitChange[] = [];
  const unstaged: SessionGitChange[] = [];
  for (const change of changes) {
    const status = statusOfXY(xyOf(change));
    if (!status) continue;
    if (status.tone === "conflict") {
      merge.push(change);
      continue;
    }
    if (status.staged) staged.push(change);
    if (status.unstaged) unstaged.push(change);
  }
  return { merge, staged, unstaged };
}
