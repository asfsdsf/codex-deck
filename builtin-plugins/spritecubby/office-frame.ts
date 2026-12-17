/**
 * Codex Deck's side of SpriteCubby's embedding protocol (`spritecubby.embed`,
 * see SpriteCubby's docs/EMBEDDING.md): say hello to the office in the frame
 * with its embed key, then focus agents and hear what the office shows.
 *
 * Messages are accepted only from the frame's window and the office's origin,
 * and posted only to that origin.
 */

export const EMBED_PROTOCOL = "spritecubby.embed";
const EMBED_VERSION = 1;
/** Hello is repeated until the office answers; the page may still be booting. */
const HELLO_RETRY_MS = 1000;
const HELLO_ATTEMPTS = 40;

export interface OfficeSubject {
  kind: "agent" | "robot";
  id: string;
  name: string;
  provider?: string;
  sessionId?: string;
}

export interface FocusRequest {
  town?: string;
  characterId?: string;
  provider?: string;
  sessionId?: string;
  /** Open the agent's talk pane too (default true). */
  panel?: boolean;
}

export type FrameState = "idle" | "connecting" | "connected" | "refused";

export interface FrameSnapshot {
  state: FrameState;
  town: string | null;
  selection: OfficeSubject | null;
  error: string | null;
}

/** What the office says about a session it asks Codex Deck to open. */
export interface OpenSessionDetails {
  /** The agent's provider (`codex`, `dsh`, …); null from an older office plugin. */
  provider: string | null;
  cwd: string | null;
}

export interface OfficeFrameEvents {
  /** The office asked Codex Deck to open an agent's session. */
  openSession(threadId: string, details: OpenSessionDetails): void;
}

type Listener = () => void;

export class OfficeFrame {
  private frame: HTMLIFrameElement | null = null;
  private origin = "";
  private key = "";
  private snapshot: FrameSnapshot = {
    state: "idle",
    town: null,
    selection: null,
    error: null,
  };
  private listeners = new Set<Listener>();
  private pendingFocus: FocusRequest | null = null;
  private helloTimer: ReturnType<typeof setInterval> | null = null;
  private helloCount = 0;
  private removeWindowListener: (() => void) | null = null;

  constructor(private readonly events: OfficeFrameEvents) {}

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): FrameSnapshot => this.snapshot;

  private set(patch: Partial<FrameSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  /** Connect to the office shown in `frame`; the returned function lets it go. */
  attach(frame: HTMLIFrameElement, origin: string, key: string): () => void {
    this.detach();
    this.frame = frame;
    this.origin = origin;
    this.key = key;
    const onMessage = (event: MessageEvent) => this.receive(event);
    window.addEventListener("message", onMessage);
    this.removeWindowListener = () =>
      window.removeEventListener("message", onMessage);
    const onLoad = () => this.greet();
    frame.addEventListener("load", onLoad);
    this.greet();
    return () => {
      frame.removeEventListener("load", onLoad);
      if (this.frame === frame) this.detach();
    };
  }

  private detach(): void {
    this.removeWindowListener?.();
    this.removeWindowListener = null;
    this.stopHello();
    this.frame = null;
    this.set({ state: "idle", town: null, selection: null, error: null });
  }

  private post(message: Record<string, unknown>): boolean {
    const target = this.frame?.contentWindow;
    if (!target || !this.origin) return false;
    try {
      target.postMessage(
        { protocol: EMBED_PROTOCOL, version: EMBED_VERSION, ...message },
        this.origin,
      );
      return true;
    } catch {
      return false;
    }
  }

  /** (Re)start the handshake: on attach and on every load of the frame. */
  private greet(): void {
    this.stopHello();
    this.helloCount = 0;
    this.set({ state: "connecting", error: null });
    const hello = () => {
      if (
        this.snapshot.state === "connected" ||
        this.helloCount++ >= HELLO_ATTEMPTS
      ) {
        this.stopHello();
        if (this.snapshot.state === "connecting")
          this.set({
            error:
              "The office did not answer. Reload it, or update SpriteCubby if it is older than Codex Deck.",
          });
        return;
      }
      this.post({
        type: "hello",
        key: this.key,
        host: { name: "Codex Deck", features: ["codex-deck", "open-session"] },
      });
    };
    hello();
    this.helloTimer = setInterval(hello, HELLO_RETRY_MS);
  }

  private stopHello(): void {
    if (this.helloTimer) clearInterval(this.helloTimer);
    this.helloTimer = null;
  }

  private receive(event: MessageEvent): void {
    if (
      !this.frame ||
      event.source !== this.frame.contentWindow ||
      event.origin !== this.origin
    )
      return;
    const data = event.data as Record<string, unknown> | null;
    if (!data || typeof data !== "object" || data.protocol !== EMBED_PROTOCOL)
      return;
    switch (data.type) {
      case "ready": {
        this.stopHello();
        this.set({
          state: "connected",
          town: typeof data.town === "string" ? data.town : null,
          error: null,
        });
        const focus = this.pendingFocus;
        this.pendingFocus = null;
        if (focus) this.focus(focus);
        return;
      }
      case "refused":
        this.stopHello();
        this.set({
          state: "refused",
          error:
            typeof data.reason === "string"
              ? data.reason
              : "The office refused Codex Deck.",
        });
        return;
      case "town":
        if (typeof data.town === "string") this.set({ town: data.town });
        return;
      case "selection": {
        const subject = data.subject as OfficeSubject | null;
        this.set({
          selection: subject && typeof subject.id === "string" ? subject : null,
        });
        return;
      }
      case "message": {
        const payload = (data.payload ?? {}) as Record<string, unknown>;
        const text = (value: unknown) =>
          typeof value === "string" && value ? value : null;
        if (
          data.topic === "codex-deck/open-session" &&
          typeof payload.threadId === "string"
        )
          this.events.openSession(payload.threadId, {
            provider: text(payload.provider),
            cwd: text(payload.cwd),
          });
        return;
      }
      default:
        return;
    }
  }

  /** Show an agent in the office; waits for the handshake when needed. */
  focus(request: FocusRequest): void {
    if (this.snapshot.state !== "connected") {
      this.pendingFocus = request;
      return;
    }
    this.post({ type: "focus", ...request });
  }

  /** Run an office command (for example `agents.create`). */
  command(id: string, args?: Record<string, unknown>): boolean {
    if (this.snapshot.state !== "connected") return false;
    return this.post({ type: "command", id, ...(args ? { args } : {}) });
  }
}
