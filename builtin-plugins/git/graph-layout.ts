// Commit-graph layout adapted from dsh-better-sidebar's graph-layout.ts and
// GitGraphSection.tsx (MIT, see web/components/deepseek/LICENSE.better-sidebar).

/** One-line rows: lane rail + ref pills + subject on a single 28px line. */
export const GRAPH_ROW_HEIGHT = 28;
/** Lane colours are five theme slots (`[data-color]` in right-pane.css). */
export const GRAPH_PALETTE_SIZE = 5;
/** Corner radius of a lane-change bend, clamped per edge by its room. */
const CORNER_RADIUS = 4;
/** Half the 1.5px rail stroke: a join edge runs along the row's bottom edge,
 * and the next row's background would cover the half that spills over. */
const STROKE_INSET = 0.75;

export interface GraphNode {
  hashFull: string;
  parents: string[];
}

/** One edge piece inside a row, in row-fraction space (y 0..1, centre 0.5). */
export interface GraphSegment {
  fromLane: number;
  toLane: number;
  fromY: number;
  toY: number;
  colorIndex: number;
  /** The edge ends in a line that already exists (a branch reaching its fork). */
  join: boolean;
  targetHash: string;
}

export interface GraphRow {
  hashFull: string;
  lane: number;
  colorIndex: number;
  laneCount: number;
  segments: GraphSegment[];
}

export const colorSlot = (colorIndex: number): number =>
  colorIndex % GRAPH_PALETTE_SIZE;

export const laneX = (lane: number): number => 10 + lane * 12;

/**
 * The SVG path of one segment: a rectangular edge with one rounded elbow.
 * An edge that opens a line leaves the node horizontally and rounds down into
 * its new lane; an edge that joins a line runs down its own lane and turns into
 * the surviving lane along the row boundary, so no stretch of the leaving
 * branch's colour is painted onto the surviving line.
 */
export function edgePath(
  segment: GraphSegment,
  toX: (lane: number) => number,
  rowHeight: number,
): string {
  const x1 = toX(segment.fromLane);
  const x2 = toX(segment.toLane);
  const y1 = segment.fromY * rowHeight;
  const y2 = segment.toY * rowHeight;
  if (x1 === x2 || y1 === y2) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const dx = Math.sign(x2 - x1);
  const dy = Math.sign(y2 - y1);
  const r = Math.min(
    CORNER_RADIUS,
    Math.abs(x2 - x1) / 2,
    Math.abs(y2 - y1) / 2,
  );
  if (segment.join || segment.toY === 0.5) {
    const yb = y2 - STROKE_INSET;
    const rj = Math.min(r, Math.abs(yb - y1) / 2);
    return `M ${x1} ${y1} L ${x1} ${yb - dy * rj} Q ${x1} ${yb} ${x1 + dx * rj} ${yb} L ${x2} ${yb}`;
  }
  if (segment.fromY === 0.5)
    return `M ${x1} ${y1} L ${x2 - dx * r} ${y1} Q ${x2} ${y1} ${x2} ${y1 + dy * r} L ${x2} ${y2}`;
  const ym = (y1 + y2) / 2;
  return `M ${x1} ${y1} L ${x1} ${ym - dy * r} Q ${x1} ${ym} ${x1 + dx * r} ${ym} L ${x2 - dx * r} ${ym} Q ${x2} ${ym} ${x2} ${ym + dy * r} L ${x2} ${y2}`;
}

interface Reservation {
  hash: string;
  lane: number;
  colorIndex: number;
}

/**
 * Lay out a child-before-parent commit prefix without looking ahead. Segments
 * render before the node, whose centre is (lane, 0.5). Recomputing over a
 * longer prefix after another page arrives leaves every earlier row unchanged.
 * First-parent continuations keep their lane and colour; other new lines get
 * new colour indices. Vacant lanes are reused, but live lanes never shift.
 */
export function layoutGraph(nodes: readonly GraphNode[]): GraphRow[] {
  const lanes: Array<Reservation | undefined> = [];
  const targets = new Map<string, Reservation>();
  const rows: GraphRow[] = [];
  let nextColor = 0;
  for (const node of nodes) {
    let freeCursor = 0;
    // Never hand out the lane this row's node sits on: the row still draws
    // the node's own edges there.
    const freeLane = (exclude: number): number => {
      while (lanes[freeCursor] !== undefined || freeCursor === exclude)
        freeCursor += 1;
      return freeCursor++;
    };
    const incoming = targets.get(node.hashFull);
    const lane = incoming?.lane ?? freeLane(-1);
    const colorIndex = incoming?.colorIndex ?? nextColor++;
    const segments: GraphSegment[] = [];
    let laneCount = Math.max(lanes.length, lane + 1);
    for (const reservation of lanes) {
      if (!reservation) continue;
      segments.push({
        fromLane: reservation.lane,
        toLane: reservation.lane,
        fromY: 0,
        toY: reservation === incoming ? 0.5 : 1,
        colorIndex: reservation.colorIndex,
        join: false,
        targetHash: reservation.hash,
      });
    }
    if (incoming) {
      targets.delete(node.hashFull);
      lanes[lane] = undefined;
    }
    let firstParent = true;
    for (const hash of new Set(node.parents)) {
      let reservation = targets.get(hash);
      const opening = reservation === undefined;
      if (!reservation) {
        const parentLane = firstParent ? lane : freeLane(lane);
        reservation = {
          hash,
          lane: parentLane,
          colorIndex: firstParent ? colorIndex : nextColor++,
        };
        lanes[parentLane] = reservation;
        targets.set(hash, reservation);
      }
      segments.push({
        fromLane: lane,
        toLane: reservation.lane,
        fromY: 0.5,
        toY: 1,
        colorIndex: opening ? reservation.colorIndex : colorIndex,
        join: !opening,
        targetHash: hash,
      });
      laneCount = Math.max(laneCount, reservation.lane + 1);
      firstParent = false;
    }
    rows.push({
      hashFull: node.hashFull,
      lane,
      colorIndex,
      laneCount,
      segments,
    });
    while (lanes.length && lanes[lanes.length - 1] === undefined) lanes.pop();
  }
  return rows;
}

/** The mounted row range for one scroll position, plus the spacer heights. */
export function windowedRange(options: {
  count: number;
  rowHeight: number;
  scrollTop: number;
  viewportHeight: number;
  overscan?: number;
}): { start: number; end: number; top: number; bottom: number } {
  const { count, rowHeight, scrollTop, viewportHeight } = options;
  const overscan = Math.max(0, options.overscan ?? 8);
  if (count <= 0 || rowHeight <= 0)
    return { start: 0, end: 0, top: 0, bottom: 0 };
  const visible =
    Math.max(1, Math.ceil(Math.max(0, viewportHeight) / rowHeight)) +
    overscan * 2;
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight) - overscan;
  const start = Math.min(Math.max(0, first), count - 1);
  const end = Math.min(count, start + visible);
  return {
    start,
    end,
    top: start * rowHeight,
    bottom: (count - end) * rowHeight,
  };
}

/** The server's tag decoration prefix; Git forbids spaces and colons in ref
 * names, so it cannot collide with a branch. */
const TAG_PREFIX = "tag: ";

export function isTagRef(ref: string): boolean {
  return ref.startsWith(TAG_PREFIX);
}

export type RefTone = "head" | "tag" | "remote" | "local";

export interface RefPill {
  name: string;
  tone: RefTone;
  current: boolean;
}

/** `origin/main`-style names, told apart from local branches by full ref. */
export function remoteRefNames(
  branches: ReadonlyArray<{ ref: string; name: string }>,
): Set<string> {
  return new Set(
    branches
      .filter((item) => item.ref.startsWith("refs/remotes/"))
      .map((item) => item.name),
  );
}

/**
 * The pills one commit's refs render as. A literal `HEAD` folds into the
 * current local branch's pill as a leading check; only a detached HEAD shows
 * its own pill. Tags never take that fold.
 */
export function refPills(
  refs: readonly string[],
  remotes: ReadonlySet<string>,
): RefPill[] {
  const atHead = refs.includes("HEAD");
  const named = refs.filter((ref) => ref !== "HEAD");
  const current = atHead
    ? named.find((ref) => !isTagRef(ref) && !remotes.has(ref))
    : undefined;
  const pills: RefPill[] = named.map((name) => ({
    name,
    tone:
      name === current
        ? "head"
        : isTagRef(name)
          ? "tag"
          : remotes.has(name)
            ? "remote"
            : "local",
    current: name === current,
  }));
  if (atHead && current === undefined)
    pills.unshift({ name: "HEAD", tone: "head", current: true });
  return pills;
}

/** `git log %B` repeats the subject as its first line; details show the rest. */
export function messageBodyOf(entry: {
  message: string;
  subject: string;
}): string {
  const lines = entry.message.replace(/\r\n/g, "\n").split("\n");
  return (
    (lines[0] ?? "").trim() === entry.subject.trim() ? lines.slice(1) : lines
  )
    .join("\n")
    .trim();
}

export function relativeTime(iso: string, now = Date.now()): string {
  const then = Date.parse(
    iso.replace(" ", "T").replace(/ ([+-]\d{2})(\d{2})$/, "$1:$2"),
  );
  if (Number.isNaN(then)) return iso;
  const seconds = Math.floor((now - then) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  if (seconds < 172800) return "yesterday";
  const date = new Date(then);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
