import {
  AppWindow,
  Globe,
  PanelTop,
  Play,
  Plug,
  RotateCcw,
  Store,
} from "lucide-react";
import type { ViewProps } from "../../plugin-sdk";
import {
  ActionButton,
  CodexConnectionSection,
  HostNote,
  LoadingState,
  NoticeLine,
  Pill,
  Row,
  Section,
  StatePill,
  useKimiActions,
  useKimiStatus,
  type KimiActions,
  type ServerCall,
} from "../kimi/kimi-ui";
import type { KimiBrowserStatus } from "../kimi/types";

function ExtensionSection({
  status,
  actions,
}: {
  status: KimiBrowserStatus;
  actions: KimiActions;
}) {
  const { bridge } = status;
  const connected = bridge.extensionConnected;
  return (
    <Section
      title="Browser extension"
      description={`Install the Kimi extension in Chrome or Edge on ${status.host}. Kimi's panel walks you through adding, enabling and pinning it; the store buttons open the extension page directly.`}
    >
      <Row
        icon={Plug}
        title="Kimi extension"
        status={
          connected === null ? (
            <Pill tone="muted">Bridge stopped</Pill>
          ) : (
            <StatePill
              value={connected}
              yes={
                bridge.extensionVersion
                  ? `Connected · v${bridge.extensionVersion}`
                  : "Connected"
              }
              no="Not connected"
              noTone="warn"
            />
          )
        }
        description={
          connected === null
            ? "Start the browser bridge to see whether the extension is connected."
            : connected
              ? "The extension is talking to the bridge."
              : "Install or enable the extension, then open the browser."
        }
      >
        <ActionButton
          variant="primary"
          icon={PanelTop}
          busy={actions.busy === "panel"}
          disabled={!status.app.installed || actions.busy !== null}
          onClick={() => void actions.run("panel", "openControlPanel")}
        >
          Install with Kimi's guide
        </ActionButton>
      </Row>
      {status.browsers.map((browser) => (
        <Row
          key={browser.id}
          icon={Globe}
          title={browser.name}
          status={
            browser.installed ? null : <Pill tone="muted">Not installed</Pill>
          }
          description={
            <a
              href={browser.storeUrl}
              target="_blank"
              rel="noreferrer"
              className="text-cyan-300 underline-offset-2 hover:underline"
            >
              {browser.storeUrl}
            </a>
          }
        >
          <ActionButton
            icon={Store}
            busy={actions.busy === `store:${browser.id}`}
            disabled={!browser.installed || actions.busy !== null}
            onClick={() =>
              void actions.run(`store:${browser.id}`, "openExtensionStore", {
                browser: browser.id,
              })
            }
          >
            Open store page
          </ActionButton>
        </Row>
      ))}
    </Section>
  );
}

function BridgeSection({
  status,
  actions,
}: {
  status: KimiBrowserStatus;
  actions: KimiActions;
}) {
  const { bridge } = status;
  return (
    <Section
      title="Browser bridge"
      description="kimi-webbridge is the local daemon between Kimi and the extension. It listens on this Mac only."
    >
      <Row
        icon={AppWindow}
        title="kimi-webbridge"
        status={
          !bridge.available ? (
            <Pill tone="error">Not installed</Pill>
          ) : bridge.running ? (
            <Pill tone="ok">Running</Pill>
          ) : (
            <Pill tone="warn">Stopped</Pill>
          )
        }
        description={
          bridge.error ? (
            <span className="text-rose-300">{bridge.error}</span>
          ) : bridge.available ? (
            <>
              {bridge.addr ? (
                <code className="font-mono">{bridge.addr}</code>
              ) : null}
              {bridge.version ? ` · v${bridge.version}` : ""}
              {bridge.versionMismatch
                ? " · The extension and bridge versions differ; update the extension."
                : ""}
            </>
          ) : (
            "Comes with KimiCU.app. Install KimiCU first."
          )
        }
      >
        {bridge.available && !bridge.running ? (
          <ActionButton
            variant="primary"
            icon={Play}
            busy={actions.busy === "bridge"}
            disabled={actions.busy !== null}
            onClick={() => void actions.run("bridge", "startBridge")}
          >
            Start
          </ActionButton>
        ) : null}
        {bridge.running ? (
          <ActionButton
            icon={RotateCcw}
            busy={actions.busy === "bridge"}
            disabled={actions.busy !== null}
            onClick={() => void actions.run("bridge", "restartBridge")}
          >
            Restart
          </ActionButton>
        ) : null}
      </Row>
    </Section>
  );
}

export default function BrowserUseSettings({
  active,
  call,
  openComputerUse,
}: ViewProps & { call: ServerCall; openComputerUse: () => void }) {
  const { status, error, refresh } = useKimiStatus<KimiBrowserStatus>(
    call,
    active,
  );
  const actions = useKimiActions(call, refresh);
  if (!status) return <LoadingState error={error} />;
  if (!status.supported)
    return (
      <NoticeLine
        notice={{
          tone: "error",
          text:
            status.unsupportedReason ?? "Browser use is not available here.",
        }}
      />
    );
  return (
    <div className="min-w-0 space-y-4">
      <HostNote status={status} />
      <NoticeLine notice={actions.notice} />
      {!status.app.installed ? (
        <Section title="KimiCU app">
          <Row
            icon={AppWindow}
            title="Kimi Computer Use"
            status={<Pill tone="error">Not installed</Pill>}
            description="Browser use runs through KimiCU.app. Install it from the Computer use page."
          >
            <ActionButton variant="primary" onClick={openComputerUse}>
              Set up Computer use
            </ActionButton>
          </Row>
        </Section>
      ) : null}
      <ExtensionSection status={status} actions={actions} />
      <BridgeSection status={status} actions={actions} />
      <Section
        title="Kimi switches"
        description="KimiCU's own panel decides which kinds of control Kimi allows. Codex Deck shows them; change them in the panel."
      >
        <Row
          icon={Globe}
          title="Browser"
          status={
            <StatePill
              value={status.features.browserUse}
              yes="On"
              no="Off"
              noTone="warn"
            />
          }
          description="Allow Kimi to read pages, click, and fill in forms in your browser."
        >
          <ActionButton
            icon={PanelTop}
            busy={actions.busy === "panel"}
            disabled={!status.app.installed || actions.busy !== null}
            onClick={() => void actions.run("panel", "openControlPanel")}
          >
            Open Kimi panel
          </ActionButton>
        </Row>
      </Section>
      <CodexConnectionSection
        status={status}
        actions={actions}
        sharedWith="Computer use"
      />
    </div>
  );
}
