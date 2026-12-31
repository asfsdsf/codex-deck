const value = (input) =>
  typeof input === "string" &&
  input.length <= 1024 &&
  !/[\x00-\x1f]/.test(input)
    ? input
    : null;
const levels = (items = []) =>
  [
    ...new Set(
      items.filter((item) => value(item) !== null && item.length <= 128),
    ),
  ].slice(0, 32);

// These pins are known before a config file exists or can be parsed. A
// failed lookup may still show them in the draft, without enabling edits.
const overrides = {
  claude: ["ANTHROPIC_MODEL", "CLAUDE_CODE_EFFORT_LEVEL"],
  kimi: ["KIMI_MODEL_NAME", "KIMI_MODEL_THINKING_EFFORT"],
  gemini: ["GEMINI_MODEL"],
  qwen: ["QWEN_MODEL"],
  goose: ["GOOSE_MODEL", "GOOSE_THINKING_EFFORT"],
};

export function launchPins(home, native) {
  const [modelEnv, effortEnv] = overrides[home.type] ?? [];
  return {
    modelEnv,
    effortEnv,
    model: modelEnv && home.env(modelEnv)?.trim(),
    effort:
      effortEnv && !(home.type === "kimi" && native?.effort === "off")
        ? home.env(effortEnv)?.trim()
        : undefined,
  };
}

// The cache is the original session/new answer for this running home, never
// the current state of an unrelated session, and never a reason to start one.
export function preview(home, native, pins = launchPins(home, native)) {
  const acp = home.initial ?? {
    models: [],
    current: null,
    efforts: [],
    effort: null,
  };
  const choices = new Map();
  const configured = value(
    pins.model ||
      (native && Object.hasOwn(native, "current")
        ? native.current
        : native?.model),
  );
  const current = configured || value(acp.current);
  const configuredEffort = value(pins.effort || native?.effort);
  const effortSetting =
    native && Object.hasOwn(native, "effortSetting")
      ? value(native.effortSetting)
      : value(native?.effort);
  const effort =
    configuredEffort ?? (current === acp.current ? value(acp.effort) : null);
  const add = (row) => {
    const id = value(row.id);
    if (!id || (choices.size >= 2000 && !choices.has(id) && id !== current))
      return;
    const previous = choices.get(id);
    const name = previous?.name ?? (value(row.name) || id);
    const efforts =
      id === acp.current && acp.efforts.length
        ? acp.efforts
        : (row.efforts ?? previous?.efforts ?? native?.efforts ?? acp.efforts);
    choices.set(id, {
      id,
      name,
      efforts: levels(efforts),
      defaultEffort:
        value(row.defaultEffort) ?? previous?.defaultEffort ?? null,
    });
  };
  for (const row of native?.models ?? []) add(row);
  for (const row of acp.models) add(row);
  if (current && !choices.has(current))
    add({
      id: current,
      name:
        native?.provider && configured
          ? native.model + " (" + native.provider + ")"
          : current,
    });
  return {
    model: current,
    effort,
    // A process can cache its settings. A preview is advisory unless the
    // user explicitly requests a checked selection for this draft.
    differsFromLast: Boolean(
      (configured && acp.current && configured !== acp.current) ||
      (configuredEffort &&
        acp.effort !== null &&
        configuredEffort !== acp.effort),
    ),
    inheritsModelEffort: !!native && Object.hasOwn(native, "effortSetting"),
    effortPerModel: !!native?.effortPerModel,
    modelSource: pins.model
      ? pins.modelEnv
      : configured
        ? "file"
        : acp.current
          ? "acp"
          : null,
    effortSource: pins.effort
      ? pins.effortEnv
      : configuredEffort
        ? "file"
        : effort !== null
          ? "acp"
          : null,
    models: [...choices.values()],
    efforts:
      choices.get(current)?.efforts ??
      levels(acp.efforts.length ? acp.efforts : native?.efforts),
    fields: native
      ? {
          model: value(native.model),
          ...(Object.hasOwn(native, "provider")
            ? { provider: value(native.provider) }
            : {}),
          ...(native.hasEffort ? { effort: effortSetting } : {}),
        }
      : null,
  };
}
