import { lazy, Suspense, useCallback, useState } from "react";
import {
  AppWindow,
  Download,
  ExternalLink,
  Eye,
  HeartPulse,
  Hammer,
  KeyRound,
  MousePointerClick,
  PanelTop,
  RefreshCw,
  ServerCog,
  ShieldCheck,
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
  StatePill,
  useKimiActions,
  useKimiStatus,
  type KimiActions,
  type ServerCall,
} from "../kimi/kimi-ui";
import {
  Collapsible,
  JobLog,
  McpConnectionSection,
  Toggle,
} from "../own/own-ui";
import {
  CU_MCP_SERVER_NAME,
  type ComputerUseStatus,
  type OwnCheck,
} from "../own/types";

const KimiComputerUse = lazy(() => import("./kimi-computer-use"));

function HelperSection({
  status,
  actions,
}: {
  status: ComputerUseStatus;
  actions: KimiActions;
}) {
  const { helper, service, build } = status;
  const building = build.running;
  const failed = !building && build.finishedAt !== null && build.exitCode !== 0;
  const pill = building ? (
    <Pill tone="warn">Building</Pill>
  ) : !helper.installed ? (
    <Pill tone="error">Not installed</Pill>
  ) : helper.upToDate === false ? (
    <Pill tone="warn">Update available</Pill>
  ) : (
    <Pill tone="ok">{helper.version ? `v${helper.version}` : "Installed"}</Pill>
  );
  return (
    <Section title="Helper app">
      <Row
        icon={AppWindow}
        title="Codex Deck Computer Use"
        status={pill}
        description={
          helper.installed ? (
            <code className="font-mono">{helper.appPath}</code>
          ) : (
            "Open source helper, built on this Mac from Codex Deck's Swift sources. It reads app windows and clicks, types and scrolls for Codex, usually without taking over your mouse."
          )
        }
      >
        {helper.installed ? (
          <ActionButton
            icon={PanelTop}
            busy={actions.busy === "panel"}
            disabled={actions.busy !== null}
            onClick={() => void actions.run("panel", "openPanel")}
          >
            Open panel
          </ActionButton>
        ) : null}
        {!helper.installed || helper.upToDate === false ? (
          helper.canBuild ? (
            <ActionButton
              variant="primary"
              icon={helper.installed ? RefreshCw : Download}
              busy={building || actions.busy === "install"}
              disabled={actions.busy !== null}
              onClick={() => void actions.run("install", "install")}
            >
              {helper.installed ? "Update" : "Install"}
            </ActionButton>
          ) : (
            <ActionButton
              icon={Hammer}
              busy={actions.busy === "clt"}
              disabled={actions.busy !== null}
              onClick={() => void actions.run("clt", "installCommandLineTools")}
            >
              Install Command Line Tools
            </ActionButton>
          )
        ) : null}
      </Row>
      {!helper.canBuild && (!helper.installed || helper.upToDate === false) ? (
        <p className="pb-3 text-xs leading-5 text-zinc-500">
          Building the helper needs Apple's Command Line Tools (Swift). Install
          them once, then click Install.
        </p>
      ) : null}
      {helper.installed &&
      helper.upToDate === false &&
      !status.signing.identity ? (
        <p className="pb-3 text-xs leading-5 text-amber-300">
          After an update macOS treats the helper as a new app: allow
          Accessibility and Screen Recording again, or set up signing below so
          updates keep them.
        </p>
      ) : null}
      <JobLog
        running={building}
        failed={failed}
        exitCode={build.exitCode}
        log={build.log}
        runningText="Building and installing the helper… (about a minute)"
      />
      {helper.installed ? (
        <Row
          icon={ServerCog}
          title="Background service"
          status={
            <Pill tone={service.running ? "ok" : "warn"}>
              {service.running ? "Running" : "Not running"}
            </Pill>
          }
          description={
            service.error ??
            "Holds the macOS permissions and draws Codex's pointer. It starts when Codex needs it."
          }
        />
      ) : null}
      <SigningRow status={status} actions={actions} />
    </Section>
  );
}

/**
 * Signing with a local certificate, so that updates keep the permissions.
 * Ad hoc builds are new apps to macOS each time.
 */
function SigningRow({
  status,
  actions,
}: {
  status: ComputerUseStatus;
  actions: KimiActions;
}) {
  const { helper, signing, build } = status;
  if (!status.supported) return null;
  const signed = helper.signing === "local";
  const ready = signing.identity && !signed;
  const pill = signed ? (
    <Pill tone="ok">On</Pill>
  ) : ready ? (
    <Pill tone="warn">Update needed</Pill>
  ) : (
    <Pill tone="muted">Off</Pill>
  );
  const description = signed
    ? `Signed with "${signing.name}" from your login keychain, so updates keep Accessibility and Screen Recording.`
    : ready
      ? `"${signing.name}" is in your login keychain. Update the helper once and allow its permissions one last time; later updates keep them. macOS may ask whether codesign can use the key: choose Always Allow.`
      : `Each update currently needs the permissions again. Set up creates a code-signing certificate, "${signing.name}", in your login keychain. Its private key stays on this Mac and only codesign may use it, so only helpers built here keep your permissions.`;
  return (
    <Row
      icon={KeyRound}
      title="Keep permissions across updates"
      status={pill}
      description={description}
    >
      {!signing.identity ? (
        <ActionButton
          icon={KeyRound}
          busy={actions.busy === "signing"}
          disabled={actions.busy !== null}
          onClick={() => void actions.run("signing", "setUpSigning")}
        >
          Set up
        </ActionButton>
      ) : ready && helper.installed && helper.canBuild ? (
        <ActionButton
          variant="primary"
          icon={RefreshCw}
          busy={build.running || actions.busy === "install"}
          disabled={actions.busy !== null || build.running}
          onClick={() => void actions.run("install", "install")}
        >
          Update and sign
        </ActionButton>
      ) : null}
    </Row>
  );
}

const PERMISSIONS = [
  {
    kind: "accessibility",
    key: "accessibility",
    title: "Accessibility",
    description: "Click, type and scroll in apps.",
    icon: MousePointerClick,
  },
  {
    kind: "screen-recording",
    key: "screenRecording",
    title: "Screen Recording",
    description: "See windows and take screenshots.",
    icon: Eye,
  },
] as const;

function PermissionsSection({
  status,
  actions,
}: {
  status: ComputerUseStatus;
  actions: KimiActions;
}) {
  const usable = status.helper.installed && actions.busy === null;
  return (
    <Section
      title="macOS permissions"
      description="macOS grants these to Codex Deck Computer Use.app, not to Codex or your terminal. Allow opens System Settings and a small window with the app icon to drag into the list."
    >
      {PERMISSIONS.map((permission) => {
        const granted = status.permissions[permission.key];
        return (
          <Row
            key={permission.kind}
            icon={permission.icon}
            title={permission.title}
            status={
              <StatePill
                value={granted}
                yes="Allowed"
                no="Not allowed"
                unknown={status.helper.installed ? "Unknown" : "Install first"}
              />
            }
            description={permission.description}
          >
            {granted !== true ? (
              <ActionButton
                variant="primary"
                icon={ShieldCheck}
                busy={actions.busy === `request:${permission.kind}`}
                disabled={!usable}
                onClick={() =>
                  void actions.run(
                    `request:${permission.kind}`,
                    "requestPermission",
                    { kind: permission.kind },
                  )
                }
              >
                Allow
              </ActionButton>
            ) : null}
            <ActionButton
              icon={ExternalLink}
              busy={actions.busy === `settings:${permission.kind}`}
              disabled={!usable}
              onClick={() =>
                void actions.run(
                  `settings:${permission.kind}`,
                  "openSystemSettings",
                  { kind: permission.kind },
                )
              }
            >
              System Settings
            </ActionButton>
          </Row>
        );
      })}
      <div className="flex flex-wrap gap-2 py-3">
        <ActionButton
          icon={ShieldCheck}
          busy={actions.busy === "guide"}
          disabled={!usable}
          onClick={() => void actions.run("guide", "openGuide")}
        >
          Open permission guide
        </ActionButton>
      </div>
    </Section>
  );
}

function SwitchesSection({
  status,
  actions,
}: {
  status: ComputerUseStatus;
  actions: KimiActions;
}) {
  const switches = status.switches;
  const disabled = !switches || actions.busy !== null;
  return (
    <Section
      title="Switches"
      description="The helper's own switches; its panel shows the same ones."
    >
      <Row
        icon={MousePointerClick}
        title="Computer apps"
        status={
          switches ? (
            <StatePill
              value={switches.computerUse}
              yes="On"
              no="Off"
              noTone="warn"
            />
          ) : null
        }
        description="Allow Codex to read the screen, click and type in apps."
      >
        <Toggle
          label="Computer apps"
          checked={switches?.computerUse ?? false}
          disabled={disabled}
          onChange={(value) =>
            void actions.run("switch", "setSwitch", {
              name: "computerUse",
              value,
            })
          }
        />
      </Row>
      <Row
        icon={PanelTop}
        title="Show Codex's pointer"
        description="An animated pointer travels to each target, with a ripple on clicks and an “Esc to stop” banner."
      >
        <ActionButton
          busy={actions.busy === "preview"}
          disabled={!status.helper.installed || actions.busy !== null}
          onClick={() => void actions.run("preview", "previewCursor")}
        >
          Preview
        </ActionButton>
        <Toggle
          label="Show Codex's pointer"
          checked={switches?.showCursor ?? false}
          disabled={disabled}
          onChange={(value) =>
            void actions.run("switch", "setSwitch", {
              name: "showCursor",
              value,
            })
          }
        />
      </Row>
    </Section>
  );
}

function CheckSection({
  status,
  call,
}: {
  status: ComputerUseStatus;
  call: ServerCall;
}) {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<OwnCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setChecking(true);
    setError(null);
    try {
      setResult(await call<OwnCheck>("check"));
    } catch (reason) {
      setResult(null);
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setChecking(false);
    }
  };
  return (
    <Section
      title="Check"
      description="Reads Finder's menu bar and lists windows, without clicking or typing anything."
    >
      <Row
        icon={HeartPulse}
        title="End-to-end check"
        status={
          result ? (
            <Pill tone={result.ok ? "ok" : "error"}>
              {result.ok ? "Ready" : "Not ready"}
            </Pill>
          ) : null
        }
        description={result?.message ?? undefined}
      >
        <ActionButton
          variant="primary"
          busy={checking}
          disabled={!status.helper.installed}
          onClick={() => void run()}
        >
          Run check
        </ActionButton>
      </Row>
      {result && result.items.length > 0 ? (
        <ul className="grid gap-1.5 py-3 sm:grid-cols-2">
          {result.items.map((item) => (
            <li
              key={item.id}
              className="flex min-w-0 items-center justify-between gap-2 rounded border border-zinc-800 bg-zinc-900/45 px-2.5 py-1.5 text-xs text-zinc-300"
              title={item.detail}
            >
              <span className="min-w-0 truncate">{item.label}</span>
              <StatePill value={item.ok} yes="OK" no="Failed" />
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <NoticeLine notice={{ tone: "error", text: error }} /> : null}
    </Section>
  );
}

export default function ComputerUseSettings({
  active,
  call,
  ...props
}: ViewProps & { call: ServerCall }) {
  const { status, error, refresh } = useKimiStatus<ComputerUseStatus>(
    call,
    active,
  );
  const actions = useKimiActions(call, refresh);
  const kimiCall = useCallback<ServerCall>(
    (method, params) => call(`kimi_${method}`, params),
    [call],
  );
  if (!status)
    return <LoadingState error={error} label="Checking computer use" />;
  if (!status.supported)
    return (
      <NoticeLine
        notice={{
          tone: "error",
          text:
            status.unsupportedReason ?? "Computer use is not available here.",
        }}
      />
    );
  const ready =
    status.helper.installed && status.permissions.accessibility === true;
  return (
    <div className="min-w-0 space-y-4">
      <HostNote status={status} />
      <NoticeLine notice={actions.notice} />
      <HelperSection status={status} actions={actions} />
      <PermissionsSection status={status} actions={actions} />
      <SwitchesSection status={status} actions={actions} />
      <McpConnectionSection
        connection={status.codex}
        actions={actions}
        serverName={CU_MCP_SERVER_NAME}
        description="Codex gets the computer-use tools from the helper's MCP server, added to this Codex home's config (the Codex CLI using this home gets it too)."
        canConnect={status.helper.installed}
        blockedReason="Install the helper first"
        warning={
          status.codex.connected && status.kimiConnected
            ? "Kimi Computer Use is connected as well, so Codex sees two sets of computer-use tools. Disconnect one of them."
            : !ready && status.codex.connected
              ? "Connected, but the helper still needs Accessibility before Codex can act."
              : null
        }
      />
      <CheckSection status={status} call={call} />
      <Collapsible
        title="Alternative: Kimi Computer Use"
        description="Use Moonshot's proprietary KimiCU.app instead of the open source helper."
      >
        {() => (
          <Suspense fallback={<LoadingState error={null} />}>
            <KimiComputerUse {...props} active={active} call={kimiCall} />
          </Suspense>
        )}
      </Collapsible>
    </div>
  );
}
