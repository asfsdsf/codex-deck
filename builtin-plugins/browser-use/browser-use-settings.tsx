import {
  AppWindow,
  FolderOpen,
  Globe,
  Hammer,
  MessageSquare,
  MousePointerClick,
  Play,
  Plug,
  RotateCcw,
} from "lucide-react";
import type { ViewProps } from "../../plugin-sdk";
import {
  ActionButton,
  HostNote,
  LoadingState,
  NoticeLine,
  Pill,
  Row,
  Section,
  useActions,
  useStatus,
  type Actions,
  type ServerCall,
} from "../own/settings-ui";
import { JobLog, McpConnectionSection } from "../own/own-ui";
import {
  BROWSER_MCP_SERVER_NAME,
  type BrowserControlStatus,
} from "../own/types";

function ExtensionSection({
  status,
  actions,
}: {
  status: BrowserControlStatus;
  actions: Actions;
}) {
  const { extension, bridge, build } = status;
  const canOpen = status.platform === "win32" || status.platform === "darwin";
  const connected = bridge.extensionConnected;
  const building = build.running;
  const failed = !building && build.finishedAt !== null && build.exitCode !== 0;
  const where = bridge.browsers.map((entry) => entry.browser).join(", ");
  return (
    <Section
      title="Browser extension"
      description={`Codex Deck Browser runs in Chrome or Edge on ${status.host}. It reads and operates pages for Codex, shows Codex's pointer on the page, and adds a chat in the browser's side panel.`}
    >
      <Row
        icon={Plug}
        title="Codex Deck Browser"
        status={
          connected ? (
            <Pill tone="ok">{`Connected${where ? ` · ${where}` : ""}`}</Pill>
          ) : extension.built ? (
            <Pill tone="warn">Not connected</Pill>
          ) : (
            <Pill tone="error">Not built</Pill>
          )
        }
        description={
          extension.built ? (
            <>
              <code className="font-mono">{extension.path}</code>
              {extension.version ? ` · v${extension.version}` : ""}
            </>
          ) : (
            "Build the extension once, then load it in your browser."
          )
        }
      >
        {extension.built && canOpen ? (
          <ActionButton
            icon={FolderOpen}
            busy={actions.busy === "reveal"}
            disabled={actions.busy !== null}
            onClick={() => void actions.run("reveal", "revealExtension")}
          >
            Show folder
          </ActionButton>
        ) : null}
        {extension.canBuild ? (
          <ActionButton
            variant={extension.built ? "secondary" : "primary"}
            icon={Hammer}
            busy={building || actions.busy === "build"}
            disabled={actions.busy !== null}
            onClick={() => void actions.run("build", "buildExtension")}
          >
            {extension.built ? "Rebuild" : "Build"}
          </ActionButton>
        ) : null}
      </Row>
      <JobLog
        running={building}
        failed={failed}
        exitCode={build.exitCode}
        log={build.log}
        runningText="Building the extension…"
      />
      {!connected && extension.built ? (
        <div className="space-y-3 py-3">
          <ol className="space-y-3 text-xs leading-5 text-zinc-400">
            <li className="flex gap-3">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-cyan-500/15 text-[11px] font-semibold text-cyan-200">
                1
              </span>
              <span className="min-w-0 space-y-2">
                <span className="block text-zinc-200">
                  Open the extensions page
                </span>
                <span className="flex flex-wrap gap-2">
                  {status.browsers.map((browser) =>
                    canOpen && browser.installed ? (
                      <ActionButton
                        key={browser.id}
                        icon={Globe}
                        busy={actions.busy === `page:${browser.id}`}
                        disabled={actions.busy !== null}
                        onClick={() =>
                          void actions.run(
                            `page:${browser.id}`,
                            "openExtensionsPage",
                            { browser: browser.id },
                          )
                        }
                      >
                        {browser.name}
                      </ActionButton>
                    ) : (
                      <span key={browser.id} className="self-center">
                        In {browser.name}, enter{" "}
                        <code className="select-all font-mono">
                          {browser.id}://extensions
                        </code>
                      </span>
                    ),
                  )}
                </span>
              </span>
            </li>
            <li className="flex gap-3">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-cyan-500/15 text-[11px] font-semibold text-cyan-200">
                2
              </span>
              <span className="text-zinc-200">
                Turn on Developer mode on the extensions page.
              </span>
            </li>
            <li className="flex gap-3">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-cyan-500/15 text-[11px] font-semibold text-cyan-200">
                3
              </span>
              <span className="min-w-0 space-y-2">
                <span className="block text-zinc-200">
                  Click Load unpacked and choose the folder, or drag the folder
                  onto the page.
                </span>
                {canOpen ? (
                  <span className="flex flex-wrap gap-2">
                    <ActionButton
                      icon={FolderOpen}
                      busy={actions.busy === "reveal2"}
                      disabled={actions.busy !== null}
                      onClick={() =>
                        void actions.run("reveal2", "revealExtension")
                      }
                    >
                      Show folder
                    </ActionButton>
                    {status.platform === "darwin" ? (
                      <ActionButton
                        icon={MousePointerClick}
                        busy={actions.busy === "guide"}
                        disabled={actions.busy !== null}
                        onClick={() =>
                          void actions.run("guide", "openSetupGuide")
                        }
                      >
                        Drag-and-drop guide
                      </ActionButton>
                    ) : null}
                  </span>
                ) : null}
              </span>
            </li>
          </ol>
          <p className="text-xs leading-5 text-zinc-500">
            The extension connects to the bridge on {status.host}. The bridge
            checks the extension ID before accepting a connection.
          </p>
        </div>
      ) : null}
    </Section>
  );
}

export default function BrowserUseSettings({
  active,
  call,
}: ViewProps & { call: ServerCall }) {
  const { status, error, refresh } = useStatus<BrowserControlStatus>(
    call,
    active,
  );
  const actions = useActions(call, refresh);
  if (!status)
    return <LoadingState error={error} label="Checking browser control" />;
  const { bridge } = status;
  return (
    <div className="min-w-0 space-y-4">
      <HostNote status={status} />
      <NoticeLine notice={actions.notice} />
      <ExtensionSection status={status} actions={actions} />
      <Section title="Side panel chat">
        <Row
          icon={MessageSquare}
          title="Chat beside any page"
          description={
            <>
              Click the Codex Deck icon in the browser toolbar to open the side
              panel. It talks to this Codex Deck
              {status.deckUrl ? (
                <>
                  {" "}
                  at <code className="font-mono">{status.deckUrl}</code>
                </>
              ) : null}
              , starts chats in your home folder, and shows each step Codex
              takes on the page.
            </>
          }
        />
      </Section>
      <Section
        title="Browser bridge"
        description="A small local service between the extension and Codex. It listens on 127.0.0.1 only and accepts just this extension and Codex."
      >
        <Row
          icon={AppWindow}
          title="Bridge"
          status={
            bridge.running ? (
              <Pill tone="ok">Running</Pill>
            ) : (
              <Pill tone="warn">Stopped</Pill>
            )
          }
          description={
            <>
              <code className="font-mono">127.0.0.1:{bridge.port}</code>
              {bridge.running && !bridge.browserControl
                ? " · Page control is switched off in the helper panel."
                : ""}
            </>
          }
        >
          {bridge.running ? (
            <ActionButton
              icon={RotateCcw}
              busy={actions.busy === "bridge"}
              disabled={actions.busy !== null}
              onClick={() => void actions.run("bridge", "restartBridge")}
            >
              Restart
            </ActionButton>
          ) : (
            <ActionButton
              variant="primary"
              icon={Play}
              busy={actions.busy === "bridge"}
              disabled={actions.busy !== null}
              onClick={() => void actions.run("bridge", "startBridge")}
            >
              Start
            </ActionButton>
          )}
        </Row>
      </Section>
      <McpConnectionSection
        connection={status.codex}
        actions={actions}
        serverName={BROWSER_MCP_SERVER_NAME}
        description="Codex gets the browser tools (browser_snapshot, browser_click, …) from Codex Deck's browser MCP server, added to this Codex home's config. Connecting also starts the bridge."
        canConnect
      />
    </div>
  );
}
