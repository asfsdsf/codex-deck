import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertCircle,
  AppWindow,
  ArrowUp,
  Check,
  ChevronDown,
  Clock3,
  ExternalLink,
  Eye,
  FileText,
  Globe,
  History,
  Keyboard,
  Languages,
  ListChecks,
  MousePointerClick,
  PenLine,
  Plus,
  ScrollText,
  Search,
  Settings as SettingsIcon,
  Square,
  SquareTerminal,
  X,
} from "lucide-react";
import { BRIDGE_PORT, PANEL_VIEW_KEY, type PageContext } from "../shared";
import {
  DeckClient,
  fetchBridgeStatus,
  forgetLastThread,
  lastThreadId,
  loadChats,
  loadSettings,
  resolveDeckUrl,
  saveChat,
  saveSettings,
  withPageContext,
  type ApprovalRequest,
  type BridgeStatus,
  type ChatRecord,
  type ConversationMessage,
  type Settings,
} from "./deck";
import {
  buildTurns,
  type Item,
  type Step,
  type StepKind,
  type Turn,
} from "./model";

const zh = navigator.language.toLowerCase().startsWith("zh");
const t = (en: string, cn: string) => (zh ? cn : en);

const STEP_ICONS: Record<StepKind, typeof Eye> = {
  read: FileText,
  look: Eye,
  open: Globe,
  click: MousePointerClick,
  type: PenLine,
  key: Keyboard,
  scroll: ScrollText,
  tab: AppWindow,
  wait: Clock3,
  app: AppWindow,
  command: SquareTerminal,
  search: Search,
  edit: PenLine,
  other: Check,
};

function Favicon({ page }: { page: { url: string; favIconUrl?: string } }) {
  const [failed, setFailed] = useState(false);
  let host = "";
  try {
    host = new URL(page.url).host;
  } catch {
    host = "";
  }
  // Sites serve icons of any size (some are 512 px): always draw them small.
  if (page.favIconUrl && !failed && /^https?:|^data:/.test(page.favIconUrl))
    return (
      <img
        className="favicon"
        src={page.favIconUrl}
        width={14}
        height={14}
        alt=""
        onError={() => setFailed(true)}
      />
    );
  return (
    <span className="favicon favicon-fallback">
      {(host.replace(/^www\./, "")[0] ?? "•").toUpperCase()}
    </span>
  );
}

/** A stable key for a group of steps: its first item never changes. */
function stepKey(item: Item): string | null {
  if (item.kind === "step") return item.step.id;
  return "id" in item ? item.id : null;
}

function StepList({ items, live }: { items: Item[]; live: boolean }) {
  const steps = items
    .filter((item) => item.kind === "step")
    .map((item) => (item as { step: Step }).step);
  const running = live && steps.some((step) => step.status === "running");
  const [open, setOpen] = useState(live);
  useEffect(() => {
    // Open while Codex works; fold the steps away once the answer is in.
    setOpen(live);
  }, [live]);
  const failed = steps.filter((step) => step.status === "error").length;
  const summary = running
    ? (steps.find((step) => step.status === "running")?.label ??
      t("Working", "处理中"))
    : t(
        `${steps.length} step${steps.length === 1 ? "" : "s"}`,
        `${steps.length} 个步骤`,
      ) + (failed ? t(`, ${failed} failed`, `，${failed} 个失败`) : "");
  return (
    <div className="steps">
      <button
        className="steps-head"
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        {running ? (
          <span className="spinner" />
        ) : (
          <Check size={14} color="var(--ok)" />
        )}
        <span className={running ? "shimmer" : undefined}>{summary}</span>
        <ChevronDown size={15} className={`chevron${open ? " open" : ""}`} />
      </button>
      {open ? (
        <ul className="steps-list">
          {items.map((item) => {
            if (item.kind === "commentary")
              return (
                <li key={item.id} className="step commentary">
                  <span className="step-icon" />
                  <span className="step-label">{item.text}</span>
                </li>
              );
            if (item.kind !== "step") return null;
            const Icon = STEP_ICONS[item.step.kind];
            return (
              <li key={item.step.id} className={`step ${item.step.status}`}>
                <span className="step-icon">
                  {item.step.status === "running" && live ? (
                    <span className="spinner" />
                  ) : item.step.status === "error" ? (
                    <AlertCircle />
                  ) : (
                    <Icon />
                  )}
                </span>
                <span className="step-label">{item.step.label}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

function Answer({ text }: { text: string }) {
  return (
    <div className="answer">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer">
              {children}
            </a>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}

function TurnView({
  turn,
  live,
  pendingText,
}: {
  turn: Turn;
  live: boolean;
  pendingText?: string;
}) {
  // Steps and commentary form blocks between answers.
  const blocks: ReactNode[] = [];
  let group: Item[] = [];
  const flush = (key: string) => {
    if (group.length === 0) return;
    const hasStep = group.some((item) => item.kind === "step");
    if (hasStep)
      blocks.push(
        <StepList
          key={`steps-${stepKey(group[0]!) ?? key}`}
          items={group}
          live={live}
        />,
      );
    else
      for (const item of group)
        if (item.kind === "commentary")
          blocks.push(
            <p key={item.id} className="notice muted">
              {item.text}
            </p>,
          );
    group = [];
  };
  for (const item of turn.items) {
    if (item.kind === "step" || item.kind === "commentary") {
      group.push(item);
      continue;
    }
    flush(item.id);
    if (item.kind === "answer")
      blocks.push(<Answer key={item.id} text={item.text} />);
    if (item.kind === "error")
      blocks.push(
        <div key={item.id} className="notice error">
          {item.text}
        </div>,
      );
    if (item.kind === "stopped")
      blocks.push(
        <div key={item.id} className="notice muted">
          {t("Stopped.", "已停止。")}
        </div>,
      );
  }
  flush("end");
  const lastItem = turn.items.at(-1);
  const showThinking =
    live &&
    (!lastItem || lastItem.kind === "answer"
      ? !lastItem
      : !(lastItem.kind === "step" && lastItem.step.status === "running"));
  const user =
    turn.user ?? (pendingText ? { text: pendingText, page: null } : null);
  return (
    <div className="turn">
      {user ? (
        <div className="user-row">
          {user.page ? (
            <span className="page-chip" title={user.page.url}>
              <Favicon page={user.page} />
              <span>{user.page.title || user.page.url}</span>
            </span>
          ) : null}
          <div className="user-bubble">{user.text}</div>
        </div>
      ) : null}
      <div className="assistant">
        {blocks}
        {showThinking ? (
          <span className="thinking">
            <span className="spinner" />
            <span className="shimmer">{t("Working…", "正在处理…")}</span>
          </span>
        ) : null}
      </div>
    </div>
  );
}

function ApprovalCard({
  request,
  onDecide,
}: {
  request: ApprovalRequest;
  onDecide: (id: string) => void;
}) {
  const title =
    request.kind === "fileChange"
      ? t("Codex wants to change files", "Codex 想要修改文件")
      : request.kind === "permissions"
        ? t("Codex is asking for a permission", "Codex 请求权限")
        : t("Codex wants to run a command", "Codex 想要运行命令");
  return (
    <div className="approval">
      <div className="approval-title">{title}</div>
      {request.reason ? (
        <div style={{ fontSize: 12.5, color: "var(--fg-2)" }}>
          {request.reason}
        </div>
      ) : null}
      {request.command ? <pre>{request.command}</pre> : null}
      <div className="approval-actions">
        {request.availableDecisions.map((decision, index) => (
          <button
            key={decision.id}
            type="button"
            className={`button${index === 0 ? " primary" : ""}`}
            title={decision.description}
            onClick={() => onDecide(decision.id)}
          >
            {decision.label}
          </button>
        ))}
      </div>
    </div>
  );
}

const SUGGESTIONS = [
  { icon: FileText, text: t("Summarize this page", "总结这个页面") },
  {
    icon: ListChecks,
    text: t("What are the key points here?", "这个页面的要点是什么？"),
  },
  {
    icon: Languages,
    text: t("Translate this page into English", "把这个页面翻译成中文"),
  },
  {
    icon: MousePointerClick,
    text: t(
      "Find the main action on this page and do it for me",
      "找到这个页面的主要操作并帮我完成",
    ),
  },
];

export default function App() {
  const [view, setView] = useState<"chat" | "history" | "settings">("chat");
  const [settings, setSettingsState] = useState<Partial<Settings>>({});
  const [bridge, setBridge] = useState<BridgeStatus | null>(null);
  const [deckOk, setDeckOk] = useState<boolean | null>(null);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [generating, setGenerating] = useState(false);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [page, setPage] = useState<PageContext | null>(null);
  const [attachPage, setAttachPage] = useState(true);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chats, setChats] = useState<ChatRecord[]>([]);
  const scroller = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const stickToBottom = useRef(true);

  const deckUrl = resolveDeckUrl(settings, bridge);
  const client = useMemo(() => new DeckClient(deckUrl), [deckUrl]);
  const cwd = settings.cwd || bridge?.deck?.defaultCwd || "";

  // Initial state.
  useEffect(() => {
    void (async () => {
      setSettingsState(await loadSettings());
      setChats(await loadChats());
      setThreadId(await lastThreadId());
      setPage(
        (await chrome.runtime
          .sendMessage<PageContext | null>({ type: "context" })
          .catch(() => null)) ?? null,
      );
    })();
    const listener = (message: any) => {
      if (message?.type === "context-changed") setPage(message.context ?? null);
    };
    chrome.runtime.onMessage.addListener(listener);
  }, []);

  // Connection health.
  useEffect(() => {
    let stopped = false;
    const check = async () => {
      const status = await fetchBridgeStatus();
      if (stopped) return;
      setBridge(status);
      void chrome.runtime.sendMessage({ type: "status" }).catch(() => {});
      setDeckOk(
        await new DeckClient(resolveDeckUrl(settings, status)).health(),
      );
    };
    void check();
    const timer = setInterval(check, 5000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [settings]);

  // Thread polling: fast while Codex works, slow otherwise.
  useEffect(() => {
    if (!threadId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      let live = false;
      try {
        const [state, list, requests] = await Promise.all([
          client.state(threadId),
          client.messages(threadId),
          client.approvals(threadId).catch(() => []),
        ]);
        if (stopped) return;
        live = state.isGenerating;
        setGenerating(state.isGenerating);
        setMessages(list);
        setApprovals(requests);
        setError(null);
      } catch (reason) {
        if (!stopped && deckOk !== false)
          setError(reason instanceof Error ? reason.message : String(reason));
      }
      if (!stopped) timer = setTimeout(poll, live || busy ? 900 : 4000);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [threadId, client, busy, deckOk]);

  const turns = useMemo(
    () => buildTurns(messages, generating),
    [messages, generating],
  );

  // Drop the optimistic message once the server shows it.
  useEffect(() => {
    if (pending && turns.some((turn) => turn.user?.text === pending))
      setPending(null);
  }, [turns, pending]);

  // Keep the view pinned to the newest content unless the user scrolled up.
  useEffect(() => {
    const element = scroller.current;
    if (element && stickToBottom.current)
      element.scrollTop = element.scrollHeight;
  }, [turns, pending, approvals, generating]);

  const onScroll = () => {
    const element = scroller.current;
    if (element)
      stickToBottom.current =
        element.scrollHeight - element.scrollTop - element.clientHeight < 60;
  };

  const autosize = () => {
    const element = textarea.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 180)}px`;
  };

  const send = useCallback(
    async (raw?: string) => {
      const text = (raw ?? input).trim();
      if (!text || busy) return;
      setBusy(true);
      setError(null);
      setPending(text);
      setInput("");
      requestAnimationFrame(autosize);
      stickToBottom.current = true;
      try {
        await chrome.runtime.sendMessage({ type: "resume" }).catch(() => {});
        const context =
          attachPage && page && /^https?:/.test(page.url) ? page : null;
        if (context)
          await chrome.runtime
            .sendMessage({ type: "set-current-tab", tabId: context.tabId })
            .catch(() => {});
        let id = threadId;
        if (!id) {
          if (!cwd)
            throw new Error(
              t(
                "Choose a workspace folder in Settings first.",
                "请先在设置中选择工作目录。",
              ),
            );
          id = await client.createThread(cwd);
          setThreadId(id);
          setMessages([]);
        }
        await client.send(id, withPageContext(text, context));
        setGenerating(true);
        const record: ChatRecord = {
          threadId: id,
          title: (
            chats.find((chat) => chat.threadId === id)?.title ?? text
          ).slice(0, 80),
          createdAt:
            chats.find((chat) => chat.threadId === id)?.createdAt ?? Date.now(),
          updatedAt: Date.now(),
          pageTitle: context?.title,
          pageUrl: context?.url,
        };
        await saveChat(record);
        setChats(await loadChats());
      } catch (reason) {
        setPending(null);
        setInput(text);
        setError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        setBusy(false);
      }
    },
    [input, busy, attachPage, page, threadId, cwd, client, chats],
  );

  const stop = async () => {
    await chrome.runtime.sendMessage({ type: "stop" }).catch(() => {});
    if (threadId)
      await client
        .interrupt(threadId)
        .catch((reason) => setError(String(reason)));
  };

  const newChat = async () => {
    await forgetLastThread();
    setThreadId(null);
    setMessages([]);
    setApprovals([]);
    setGenerating(false);
    setPending(null);
    setError(null);
    setView("chat");
    requestAnimationFrame(() => textarea.current?.focus());
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault();
      void send();
    }
  };

  const connection =
    deckOk === false
      ? { tone: "bad", text: t("Codex Deck is offline", "Codex Deck 未连接") }
      : !bridge
        ? {
            tone: "warn",
            text: t("Browser bridge offline", "浏览器桥接未运行"),
          }
        : bridge.browserControl === false
          ? { tone: "warn", text: t("Page control is off", "页面操作已关闭") }
          : deckOk
            ? { tone: "ok", text: t("Connected", "已连接") }
            : { tone: "", text: t("Connecting…", "连接中…") };

  const showEmpty = view === "chat" && turns.length === 0 && !pending;
  const pageAttached = attachPage && page && /^https?:/.test(page.url);

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <img src="icons/icon-48.png" alt="" />
          <div className="brand-text">
            <div className="brand-title">Codex</div>
            <div className="conn">
              <span className={`conn-dot ${connection.tone}`} />
              <span>{connection.text}</span>
            </div>
          </div>
        </div>
        <button
          className="icon-button"
          type="button"
          title={t("New chat", "新对话")}
          onClick={() => void newChat()}
        >
          <Plus />
        </button>
        <button
          className="icon-button"
          type="button"
          title={t("History", "历史")}
          onClick={() => setView(view === "history" ? "chat" : "history")}
        >
          <History />
        </button>
        <button
          className="icon-button"
          type="button"
          title={t("Settings", "设置")}
          onClick={() => setView(view === "settings" ? "chat" : "settings")}
        >
          <SettingsIcon />
        </button>
      </header>

      {view === "history" ? (
        <div className="sheet">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <h2>{t("Chats", "对话")}</h2>
            <button
              className="icon-button"
              type="button"
              onClick={() => setView("chat")}
              title={t("Close", "关闭")}
            >
              <X />
            </button>
          </div>
          {chats.length === 0 ? (
            <p className="notice muted">{t("No chats yet.", "还没有对话。")}</p>
          ) : (
            <div className="card">
              {chats.map((chat) => (
                <button
                  key={chat.threadId}
                  type="button"
                  className="row"
                  onClick={() => {
                    setThreadId(chat.threadId);
                    setMessages([]);
                    setView("chat");
                    void chrome.storage.local.set({
                      lastThreadId: chat.threadId,
                    });
                  }}
                >
                  <div className="row-main">
                    <div className="row-title">{chat.title}</div>
                    <div className="row-sub">
                      {new Date(chat.updatedAt).toLocaleString()}
                      {chat.pageUrl
                        ? ` · ${(() => {
                            try {
                              return new URL(chat.pageUrl).host;
                            } catch {
                              return "";
                            }
                          })()}`
                        : ""}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : view === "settings" ? (
        <SettingsSheet
          settings={settings}
          bridge={bridge}
          deckOk={deckOk}
          deckUrl={deckUrl}
          onClose={() => setView("chat")}
          onSave={async (next) => {
            await saveSettings(next);
            setSettingsState(await loadSettings());
            setView("chat");
          }}
        />
      ) : (
        <>
          {deckOk === false ? (
            <div className="offline">
              <b>{t("Can't reach Codex Deck", "无法连接 Codex Deck")}</b>
              <span>
                {t(
                  `Start Codex Deck on this computer (${deckUrl}). The panel reconnects by itself.`,
                  `请在这台电脑上启动 Codex Deck（${deckUrl}），面板会自动重新连接。`,
                )}
              </span>
              <div>
                <button
                  className="button"
                  type="button"
                  onClick={() => setView("settings")}
                >
                  {t("Settings", "设置")}
                </button>
              </div>
            </div>
          ) : null}
          <div className="scroll" ref={scroller} onScroll={onScroll}>
            {showEmpty ? (
              <div className="empty">
                <img className="empty-logo" src="icons/icon-128.png" alt="" />
                <h1>
                  {t(
                    "What can I do on this page?",
                    "我能在这个页面帮你做什么？",
                  )}
                </h1>
                <p>
                  {t(
                    "Ask about the page, or let Codex click, type and browse for you. You can stop it at any time.",
                    "可以询问页面内容，也可以让 Codex 帮你点击、输入和浏览，随时可以停止。",
                  )}
                </p>
                <div className="suggestions">
                  {SUGGESTIONS.map((suggestion) => (
                    <button
                      key={suggestion.text}
                      type="button"
                      className="suggestion"
                      onClick={() => void send(suggestion.text)}
                    >
                      <suggestion.icon />
                      {suggestion.text}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <>
                {turns.map((turn, index) => (
                  <TurnView
                    key={turn.id}
                    turn={turn}
                    live={generating && index === turns.length - 1 && !pending}
                  />
                ))}
                {pending ? (
                  <TurnView
                    turn={{
                      id: "pending",
                      user: {
                        text: pending,
                        page:
                          pageAttached && page
                            ? { title: page.title, url: page.url }
                            : null,
                      },
                      items: [],
                      complete: false,
                    }}
                    live
                  />
                ) : null}
                {approvals.map((request) => (
                  <ApprovalCard
                    key={request.requestId}
                    request={request}
                    onDecide={(decisionId) => {
                      if (threadId)
                        void client
                          .respond(threadId, request.requestId, decisionId)
                          .catch((reason) => setError(String(reason)));
                      setApprovals((current) =>
                        current.filter(
                          (entry) => entry.requestId !== request.requestId,
                        ),
                      );
                    }}
                  />
                ))}
              </>
            )}
            {error ? <div className="notice error">{error}</div> : null}
          </div>
          <div className="composer-wrap">
            <div className="composer">
              {page && /^https?:/.test(page.url) ? (
                <div className="composer-context">
                  <span
                    className={`context-chip${attachPage ? "" : " off"}`}
                    title={page.url}
                  >
                    <Favicon page={page} />
                    <span>{page.title || page.url}</span>
                    <button
                      type="button"
                      onClick={() => setAttachPage((value) => !value)}
                      title={
                        attachPage
                          ? t("Don't use this page", "不使用此页面")
                          : t("Use this page", "使用此页面")
                      }
                    >
                      {attachPage ? <X size={12} /> : <Plus size={12} />}
                    </button>
                  </span>
                </div>
              ) : null}
              <textarea
                ref={textarea}
                rows={1}
                value={input}
                placeholder={
                  pageAttached
                    ? t(
                        "Ask about this page, or tell Codex what to do…",
                        "询问这个页面，或告诉 Codex 要做什么…",
                      )
                    : t("Ask Codex anything…", "向 Codex 提问…")
                }
                onChange={(event) => {
                  setInput(event.target.value);
                  autosize();
                }}
                onKeyDown={onKeyDown}
              />
              <div className="composer-bar">
                <span className="composer-hint">
                  {t(
                    "Enter to send · Shift+Enter for a new line",
                    "Enter 发送 · Shift+Enter 换行",
                  )}
                </span>
                {generating ? (
                  <button
                    className="send stop"
                    type="button"
                    onClick={() => void stop()}
                    title={t("Stop", "停止")}
                  >
                    <Square fill="currentColor" />
                  </button>
                ) : (
                  <button
                    className="send"
                    type="button"
                    disabled={!input.trim() || busy || deckOk === false}
                    onClick={() => void send()}
                    title={t("Send", "发送")}
                  >
                    <ArrowUp />
                  </button>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function SettingsSheet({
  settings,
  bridge,
  deckOk,
  deckUrl,
  onClose,
  onSave,
}: {
  settings: Partial<Settings>;
  bridge: BridgeStatus | null;
  deckOk: boolean | null;
  deckUrl: string;
  onClose: () => void;
  onSave: (next: Partial<Settings>) => void;
}) {
  const [url, setUrl] = useState(settings.deckUrl ?? "");
  const [cwd, setCwd] = useState(settings.cwd ?? "");
  const status = (ok: boolean | null, yes: string, no: string) => (
    <span className="conn">
      <span className={`conn-dot ${ok ? "ok" : ok === false ? "bad" : ""}`} />
      {ok ? yes : no}
    </span>
  );
  return (
    <div className="sheet">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <h2>{t("Settings", "设置")}</h2>
        <button
          className="icon-button"
          type="button"
          onClick={onClose}
          title={t("Close", "关闭")}
        >
          <X />
        </button>
      </div>
      <div className="card">
        <div className="row">
          <div className="row-main">
            <div className="row-title">Codex Deck</div>
            <div className="row-sub">{deckUrl}</div>
          </div>
          {status(deckOk, t("Connected", "已连接"), t("Offline", "未连接"))}
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-title">{t("Browser bridge", "浏览器桥接")}</div>
            <div className="row-sub">127.0.0.1:{BRIDGE_PORT}</div>
          </div>
          {status(
            bridge ? true : false,
            t("Running", "运行中"),
            t("Offline", "未运行"),
          )}
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-title">{t("Page control", "页面操作")}</div>
            <div className="row-sub">
              {t(
                "Switch in Codex Deck Computer Use",
                "在 Codex Deck Computer Use 中切换",
              )}
            </div>
          </div>
          {status(
            bridge ? bridge.browserControl !== false : null,
            t("On", "开启"),
            t("Off", "关闭"),
          )}
        </div>
      </div>
      <div className="card">
        <div className="row">
          <div className="row-main">
            <div className="row-title">{t("Panel view", "面板视图")}</div>
            <div className="row-sub">
              {t(
                "Show Codex Deck itself here. Right-click the toolbar icon to switch back.",
                "在此显示 Codex Deck 本身。右键点击工具栏图标可切换回来。",
              )}
            </div>
          </div>
          <button
            type="button"
            className="button"
            onClick={() =>
              void chrome.storage.local.set({ [PANEL_VIEW_KEY]: "deck" })
            }
          >
            {t("Show Codex Deck", "显示 Codex Deck")}
          </button>
        </div>
      </div>
      <label className="field">
        {t("Codex Deck address", "Codex Deck 地址")}
        <input
          value={url}
          placeholder={bridge?.deck?.url ?? "http://127.0.0.1:12001"}
          onChange={(event) => setUrl(event.target.value)}
        />
        <small>
          {t(
            "Leave empty to use the address Codex Deck reports.",
            "留空则使用 Codex Deck 自动报告的地址。",
          )}
        </small>
      </label>
      <label className="field">
        {t("Workspace folder for chats", "对话使用的工作目录")}
        <input
          value={cwd}
          placeholder={bridge?.deck?.defaultCwd ?? "/Users/you"}
          onChange={(event) => setCwd(event.target.value)}
        />
        <small>
          {t(
            "Codex runs commands in this folder. Defaults to your home folder.",
            "Codex 在此目录中运行命令，默认是你的主目录。",
          )}
        </small>
      </label>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button
          className="button primary"
          type="button"
          onClick={() => onSave({ deckUrl: url.trim(), cwd: cwd.trim() })}
        >
          {t("Save", "保存")}
        </button>
        <button
          className="button"
          type="button"
          onClick={() => void chrome.tabs.create({ url: deckUrl })}
        >
          <ExternalLink size={14} />
          {t("Open Codex Deck", "打开 Codex Deck")}
        </button>
      </div>
    </div>
  );
}
