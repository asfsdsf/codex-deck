import { useState } from "react";
import {
  AppWindow,
  Download,
  ExternalLink,
  Eye,
  HeartPulse,
  MousePointerClick,
  PanelTop,
  ServerCog,
  ShieldCheck,
  Wrench,
} from "lucide-react";
import type { ViewProps } from "../../plugin-sdk";
import {
  ActionButton,
  CodeBlock,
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
import type {
  KimiHealthCheck,
  KimiPermissionKind,
  KimiServiceState,
  KimiStatus,
} from "../kimi/types";

const SERVICE_LABEL: Record<KimiServiceState, string> = {
  enabled: "Running",
  "requires-approval": "Needs approval",
  "not-registered": "Not registered",
  "not-found": "Missing",
  unknown: "Unknown",
};

/** KimiCU.app itself: install, version and its background service. */
export function KimiAppSection({
  status,
  actions,
}: {
  status: KimiStatus;
  actions: KimiActions;
}) {
  const [confirmInstall, setConfirmInstall] = useState(false);
  const { app, service, install } = status;
  const installing = install.running;
  const installFailed =
    !installing && install.finishedAt !== null && install.exitCode !== 0;
  return (
    <Section title="KimiCU app">
      <Row
        icon={AppWindow}
        title="Kimi Computer Use"
        status={
          app.installed ? (
            <Pill tone="ok">
              {app.version ? `v${app.version}` : "Installed"}
            </Pill>
          ) : installing ? (
            <Pill tone="warn">Installing</Pill>
          ) : (
            <Pill tone="error">Not installed</Pill>
          )
        }
        description={
          app.installed ? (
            <code className="font-mono">{app.path}</code>
          ) : (
            "Moonshot's macOS helper that reads app UIs and clicks, types and scrolls in the background without taking over your mouse."
          )
        }
      >
        {!app.installed && !confirmInstall ? (
          <ActionButton
            variant="primary"
            icon={Download}
            busy={installing}
            disabled={actions.busy !== null}
            onClick={() => setConfirmInstall(true)}
          >
            {installing ? "Installing" : "Install"}
          </ActionButton>
        ) : null}
      </Row>
      {confirmInstall && !app.installed ? (
        <div className="space-y-2 py-3">
          <p className="text-xs leading-5 text-zinc-400">
            This downloads and runs Moonshot's official installer on{" "}
            {status.host}. macOS may ask for your password to place KimiCU.app
            in /Applications.
          </p>
          <CodeBlock>{status.installCommand}</CodeBlock>
          <div className="flex flex-wrap gap-2">
            <ActionButton
              variant="primary"
              icon={Download}
              busy={actions.busy === "install"}
              disabled={installing || actions.busy !== null}
              onClick={() => {
                void actions
                  .run("install", "install")
                  .then(() => setConfirmInstall(false));
              }}
            >
              Run installer
            </ActionButton>
            <ActionButton onClick={() => setConfirmInstall(false)}>
              Cancel
            </ActionButton>
          </div>
        </div>
      ) : null}
      {installing || installFailed ? (
        <div className="space-y-2 py-3">
          <p
            className={`text-xs ${installFailed ? "text-rose-300" : "text-zinc-400"}`}
          >
            {installFailed
              ? `The installer stopped (exit code ${install.exitCode ?? "unknown"}).`
              : "The installer is running…"}
          </p>
          {install.log ? <CodeBlock>{install.log.trim()}</CodeBlock> : null}
        </div>
      ) : null}
      {app.installed ? (
        <Row
          icon={ServerCog}
          title="Background service"
          status={
            <Pill tone={service.state === "enabled" ? "ok" : "warn"}>
              {SERVICE_LABEL[service.state]}
            </Pill>
          }
          description={
            service.state === "requires-approval"
              ? "Allow KimiCU under System Settings → General → Login Items & Extensions."
              : (service.detail ??
                "KimiCU's launchd service holds the permissions and performs the actions.")
          }
        >
          {service.state !== "enabled" ? (
            <ActionButton
              icon={Wrench}
              busy={actions.busy === "repair"}
              disabled={actions.busy !== null}
              onClick={() => void actions.run("repair", "repairService")}
            >
              Register service
            </ActionButton>
          ) : null}
        </Row>
      ) : null}
    </Section>
  );
}

const PERMISSIONS: Array<{
  kind: KimiPermissionKind;
  title: string;
  description: string;
  icon: typeof ShieldCheck;
  key: "accessibility" | "screenRecording";
}> = [
  {
    kind: "accessibility",
    key: "accessibility",
    title: "Accessibility",
    description: "Lets Kimi click, type and scroll in apps.",
    icon: MousePointerClick,
  },
  {
    kind: "screen-recording",
    key: "screenRecording",
    title: "Screen Recording",
    description: "Lets Kimi read windows and take screenshots.",
    icon: Eye,
  },
];

function PermissionsSection({
  status,
  actions,
}: {
  status: KimiStatus;
  actions: KimiActions;
}) {
  const { permissions } = status;
  const disabled = !status.app.installed || actions.busy !== null;
  return (
    <Section
      title="macOS permissions"
      description="macOS grants these to KimiCU.app, not to Codex or Codex Deck. Kimi's guide opens System Settings and shows the app to drag into the list."
    >
      {PERMISSIONS.map((permission) => {
        const granted = permissions[permission.key];
        return (
          <Row
            key={permission.kind}
            icon={permission.icon}
            title={permission.title}
            status={
              <StatePill value={granted} yes="Granted" no="Not granted" />
            }
            description={permission.description}
          >
            {granted !== true ? (
              <ActionButton
                variant="primary"
                icon={ShieldCheck}
                busy={actions.busy === `request:${permission.kind}`}
                disabled={disabled}
                onClick={() =>
                  void actions.run(
                    `request:${permission.kind}`,
                    "requestPermission",
                    { kind: permission.kind },
                  )
                }
              >
                Authorize with Kimi
              </ActionButton>
            ) : null}
            <ActionButton
              icon={ExternalLink}
              busy={actions.busy === `settings:${permission.kind}`}
              disabled={!status.supported || actions.busy !== null}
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
      {permissions.error && status.app.installed ? (
        <p className="py-2 text-xs leading-5 text-amber-300 [overflow-wrap:anywhere]">
          KimiCU's service did not answer: {permissions.error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2 py-3">
        <ActionButton
          icon={ShieldCheck}
          busy={actions.busy === "guide"}
          disabled={disabled}
          onClick={() => void actions.run("guide", "openPermissionGuide")}
        >
          Open permission guide
        </ActionButton>
      </div>
    </Section>
  );
}

function KimiSwitchSection({
  status,
  actions,
}: {
  status: KimiStatus;
  actions: KimiActions;
}) {
  return (
    <Section
      title="Kimi switches"
      description="KimiCU's own panel decides which kinds of control Kimi allows. Codex Deck shows them; change them in the panel."
    >
      <Row
        icon={MousePointerClick}
        title="Computer apps"
        status={
          <StatePill
            value={status.features.computerUse}
            yes="On"
            no="Off"
            noTone="warn"
          />
        }
        description="Allow Kimi to read the screen, click, and type in apps."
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
  );
}

function HealthSection({
  status,
  call,
}: {
  status: KimiStatus;
  call: ServerCall;
}) {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<KimiHealthCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setChecking(true);
    setError(null);
    try {
      setResult(await call<KimiHealthCheck>("check"));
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
      description="Asks KimiCU to verify its service, permissions and runtime, and to make one read-only call. Nothing is clicked or typed."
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
          disabled={!status.app.installed}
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
}: ViewProps & { call: ServerCall }) {
  const { status, error, refresh } = useKimiStatus<KimiStatus>(call, active);
  const actions = useKimiActions(call, refresh);
  if (!status) return <LoadingState error={error} />;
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
  return (
    <div className="min-w-0 space-y-4">
      <HostNote status={status} />
      <NoticeLine notice={actions.notice} />
      <KimiAppSection status={status} actions={actions} />
      <PermissionsSection status={status} actions={actions} />
      <KimiSwitchSection status={status} actions={actions} />
      <CodexConnectionSection
        status={status}
        actions={actions}
        sharedWith="Browser use"
      />
      <HealthSection status={status} call={call} />
    </div>
  );
}
