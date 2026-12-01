import type { ClientContext } from "../../plugin-sdk";
import { OfficeFrame } from "./office-frame";
import type {
  OfficeAction,
  OfficeAgent,
  OfficeAgentsResponse,
  OfficeEmbedInfo,
  OfficeStatus,
  SourceUpdateCheck,
  SpriteCubbySettings,
  SpriteCubbyState,
} from "./types";

export const PANE_ID = "spritecubby";
const POLL_MS = 3000;

export interface StoreSnapshot {
  loaded: boolean;
  state: SpriteCubbyState | null;
  error: string | null;
  agents: OfficeAgent[];
  agentsError: string | null;
  embed: OfficeEmbedInfo | null;
}

/**
 * What every SpriteCubby piece in the page shares: the office's status and
 * agents (polled while something shows them and the page is visible, pushed
 * by the runner when it changes), the embed details, and the one office
 * frame the jumps go through.
 */
export class SpriteCubbyStore {
  readonly frame: OfficeFrame;
  private snapshot: StoreSnapshot = {
    loaded: false,
    state: null,
    error: null,
    agents: [],
    agentsError: null,
    embed: null,
  };
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private refreshing: Promise<void> | null = null;
  private disposed = false;

  constructor(private readonly ctx: ClientContext) {
    this.frame = new OfficeFrame({
      openSession: (threadId) => this.openThread(threadId),
    });
    // Registrations through ctx end with this client instance.
    ctx.events.onPush<OfficeStatus>("status", (status) =>
      this.applyStatus(status),
    );
    ctx.events.onPush<SourceUpdateCheck>("updateCheck", (check) =>
      this.applyCheck(check),
    );
    ctx.events.onResync(() => void this.refresh());
    let visible = ctx.context.get().visible;
    ctx.context.subscribe((context) => {
      if (context.visible && !visible && this.listeners.size > 0)
        void this.refresh();
      visible = context.visible;
    });
    void ctx.effect(() => () => {
      this.disposed = true;
      if (this.timer) clearTimeout(this.timer);
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) void this.refresh();
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): StoreSnapshot => this.snapshot;

  private set(patch: Partial<StoreSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  private call<T>(method: string, params?: unknown): Promise<T> {
    return this.ctx.server.call<T>(method, params, { signal: this.ctx.signal });
  }

  private applyStatus(status: OfficeStatus): void {
    if (!this.snapshot.state) return;
    const before = this.snapshot.state.status;
    this.set({ state: { ...this.snapshot.state, status } });
    if (before.phase !== status.phase || before.port !== status.port)
      void this.refresh();
  }

  private applyCheck(updateCheck: SourceUpdateCheck): void {
    if (!this.snapshot.state) return;
    this.set({ state: { ...this.snapshot.state, updateCheck } });
  }

  /** Read the state now (and the agents and embed details once it runs). */
  refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      try {
        const state = await this.call<SpriteCubbyState>("state");
        const running =
          state.status.phase === "running" && state.status.managed;
        const [embed, agents] = running
          ? await Promise.all([
              this.call<OfficeEmbedInfo | null>("embed").catch(() => null),
              this.call<OfficeAgentsResponse>("agents").catch(
                (error: unknown) => ({ agents: [], error: String(error) }),
              ),
            ])
          : [null, { agents: [], error: null } as OfficeAgentsResponse];
        this.set({
          loaded: true,
          state,
          error: null,
          embed,
          agents: agents.agents,
          agentsError: agents.error,
        });
      } catch (error) {
        if (!this.disposed)
          this.set({
            loaded: true,
            error: error instanceof Error ? error.message : String(error),
          });
      } finally {
        this.refreshing = null;
        this.schedule();
      }
    })();
    return this.refreshing;
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.disposed || this.listeners.size === 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.ctx.context.get().visible && this.listeners.size > 0)
        void this.refresh();
      else this.schedule();
    }, POLL_MS);
  }

  async control(action: OfficeAction): Promise<void> {
    await this.call("control", { action });
    await this.refresh();
  }

  /** Compare the code the office runs with what an update would run. */
  async checkUpdates(): Promise<SourceUpdateCheck> {
    const check = await this.call<SourceUpdateCheck>("checkUpdates");
    this.applyCheck(check);
    return check;
  }

  async saveSettings(
    settings: SpriteCubbySettings,
  ): Promise<SpriteCubbySettings> {
    const saved = await this.call<SpriteCubbySettings>("saveSettings", {
      settings,
    });
    await this.refresh();
    return saved;
  }

  /**
   * The office agent whose session is `threadId`, if any; with `homeId`, only
   * one whose session is in that Codex home (a copied home can hold the same
   * thread id).
   */
  agentFor(threadId: string | null, homeId?: string): OfficeAgent | null {
    if (!threadId) return null;
    return (
      this.snapshot.agents.find(
        (agent) =>
          agent.sessionId === threadId &&
          (homeId === undefined || agent.homeId === homeId),
      ) ?? null
    );
  }

  /** Open the office and show `agent` there. */
  showAgent(agent: OfficeAgent, options: { panel?: boolean } = {}): void {
    this.ctx.navigate.pane("left", PANE_ID);
    this.frame.focus({
      town: agent.town,
      characterId: agent.id,
      ...(options.panel === false ? { panel: false } : {}),
    });
  }

  /** Copy `text` to the clipboard and say so; `what` names it ("session ID"). */
  copy(text: string, what: string): void {
    const done = (ok: boolean) =>
      this.ctx.notify.toast(
        ok
          ? { tone: "success", message: `Copied ${what}.`, durationMs: 2000 }
          : { tone: "warning", message: `Could not copy the ${what}.` },
      );
    const clipboard =
      typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (!clipboard) {
      done(false);
      return;
    }
    clipboard.writeText(text).then(
      () => done(true),
      () => done(false),
    );
  }

  /** Open the agent's session in the Codex pane, in the Codex home it is in. */
  openSession(agent: OfficeAgent): void {
    if (agent.homeId === null) {
      this.ctx.notify.toast({
        tone: "warning",
        title: `${agent.name}'s session is not in Codex Deck`,
        message:
          "Its Codex home is not one of Codex Deck's Codex homes. Add that folder as a Codex home in Codex Deck's settings to open it here.",
      });
      return;
    }
    this.ctx.navigate.session(agent.sessionId, { homeId: agent.homeId });
  }

  /**
   * The office is shared by every Codex home. An agent's session lives in the
   * home the office runs in, unless the agent has a Codex home of its own:
   * open it there.
   */
  private openThread(threadId: string): void {
    const agent = this.agentFor(threadId);
    if (agent) {
      this.openSession(agent);
      return;
    }
    const homeId = this.snapshot.state?.status.homeId ?? undefined;
    this.ctx.navigate.session(threadId, homeId ? { homeId } : undefined);
  }
}
