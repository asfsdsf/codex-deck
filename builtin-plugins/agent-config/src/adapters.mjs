import { get, record } from "./formats.mjs";
import { problem } from "./files.mjs";

const text = (value) =>
  typeof value === "string" && value.trim() ? value.trim() : null;
const list = (value) => (Array.isArray(value) ? value : []);
const entries = (value) => (record(value) ? Object.entries(value) : []);
const levels = (value) => list(value).filter((item) => text(item));
const standard = ["low", "medium", "high", "xhigh"];
const modelId = (provider, model) => JSON.stringify([provider, model]);

// A form edits a small allowlist of native fields. Only scalar values and
// model catalog metadata go into the automatic preview, never the document.
function fields(data, modelPath, effortPath, options = {}) {
  return {
    model: text(get(data, modelPath)),
    effort: text(get(data, effortPath)),
    hasEffort: !!effortPath,
    edit(change) {
      const edits = [];
      if ("model" in change) edits.push([modelPath, change.model]);
      if ("effort" in change) edits.push([effortPath, change.effort]);
      return edits;
    },
    ...options,
  };
}

function claude(data, home) {
  // A settings.json env pin takes precedence over the top-level setting.
  const modelPath = text(data.env?.ANTHROPIC_MODEL)
    ? ["env", "ANTHROPIC_MODEL"]
    : ["model"];
  const modelKey = (model) => {
    if (!model) return null;
    const tier = /^(sonnet|opus|haiku|fable)(?:\[1m\])?$/i.exec(model)?.[1];
    const key = tier && "ANTHROPIC_DEFAULT_" + tier.toUpperCase() + "_MODEL";
    const actual =
      (key && (text(home.env(key)) ?? text(data.env?.[key]))) || model;
    return (
      actual
        .toLowerCase()
        .match(
          /claude-(?:opus|sonnet|haiku|fable)-\d+(?:[.-]\d{1,2}(?!\d))?/,
        )?.[0]
        .replace(".", "-") ?? model
    );
  };
  // Claude Code only consults the global fallback for older named models
  // and third-party models. Newer Claude versions have their own setting.
  const usesGlobal = (key) =>
    !/^claude-(opus|sonnet|haiku|fable)-\d/.test(key) ||
    /^claude-(?:(?:opus|sonnet)-4(?:-[5-8])?|haiku-4-5|(?:opus|sonnet)-5|fable-5(?:-1)?)$/.test(
      key,
    );
  const optionsFor = (key) => {
    if (key === "claude-opus-4-5") return ["low", "medium", "high"];
    if (/^claude-(opus|sonnet)-4-6$/.test(key))
      return ["low", "medium", "high", "max"];
    if (/claude-3|^claude-((haiku|sonnet)-4-5|(opus|sonnet)-4)$/.test(key))
      return [];
    return [...standard, "max"];
  };
  const effortPath = (model) => {
    if (text(data.env?.CLAUDE_CODE_EFFORT_LEVEL))
      return ["env", "CLAUDE_CODE_EFFORT_LEVEL"];
    const key = modelKey(model);
    if (
      key &&
      (data.modelSettings?.[key]?.effortLevel ||
        /^claude-(?:opus|sonnet|haiku|fable)-/.test(key))
    )
      return ["modelSettings", key, "effortLevel"];
    return ["effortLevel"];
  };
  const model = text(home.env("ANTHROPIC_MODEL")) ?? text(get(data, modelPath));
  const base = fields(data, modelPath, effortPath(model));
  const forModel = (id) => {
    const key = modelKey(id);
    const efforts = optionsFor(key);
    const configured =
      text(get(data, effortPath(id))) ??
      (usesGlobal(key) ? text(data.effortLevel) : null);
    return { efforts, defaultEffort: efforts.length ? configured : null };
  };
  const choice = forModel(model);
  const models = [
    ...list(data.modelPicker?.options ?? data.modelPicker).map((row) => ({
      id: row?.model,
      name: row?.label,
    })),
    ...list(data.availableModels).map((id) => ({ id })),
    ...entries(data.modelSettings).map(([id]) => ({ id })),
    ...["OPUS", "SONNET", "HAIKU", "FABLE"].map((tier) => ({
      id: data.env?.["ANTHROPIC_DEFAULT_" + tier + "_MODEL"],
    })),
  ]
    .filter((row) => text(row.id))
    .map((row) => ({ ...row, ...forModel(row.id) }));
  return {
    ...base,
    effort: choice.defaultEffort,
    effortPerModel: !text(data.env?.CLAUDE_CODE_EFFORT_LEVEL),
    models,
    efforts: choice.efforts,
    edit(change) {
      const next = "model" in change ? change.model : model;
      const target = effortPath(next);
      if (change.effort && !optionsFor(modelKey(next)).includes(change.effort))
        throw problem(
          "This Claude model does not offer that reasoning effort.",
        );
      // Claude persists max through its settings environment. For other
      // levels keep an existing env pin or edit just the selected model.
      if (change.effort === "max")
        return fields(data, modelPath, [
          "env",
          "CLAUDE_CODE_EFFORT_LEVEL",
        ]).edit(change);
      if (
        target.length === 3 &&
        !get(data, target) &&
        usesGlobal(modelKey(next)) &&
        data.effortLevel &&
        change.effort === null
      )
        return fields(data, modelPath, ["effortLevel"]).edit(change);
      return fields(data, modelPath, target).edit(change);
    },
  };
}

function kimi(data, home) {
  const models = entries(data.models).map(([id, row]) => {
    const info = { ...row, ...row?.overrides };
    const supported = levels(info.support_efforts);
    const caps = levels(info.capabilities);
    const always = caps.includes("always_thinking");
    const thinks =
      always ||
      info.adaptive_thinking === true ||
      caps.includes("thinking") ||
      supported.length ||
      /thinking|reason|^kimi-(?:code|for-coding)$/i.test(id);
    const efforts = thinks
      ? [...(always ? [] : ["off"]), ...(supported.length ? supported : ["on"])]
      : [];
    return {
      id,
      name: info.display_name,
      efforts,
      defaultEffort: supported.includes(info.default_effort)
        ? info.default_effort
        : (supported[Math.floor(supported.length / 2)] ??
          (thinks ? "on" : null)),
    };
  });
  const activeModel = text(home.env("KIMI_MODEL_NAME")) ?? data.default_model;
  const current = models.find((row) => row.id === activeModel);
  const level = text(data.thinking?.effort)?.toLowerCase() ?? null;
  const disabled = data.thinking?.enabled === false;
  // An always-thinking model still uses its saved level when disabled.
  const wanted =
    disabled && (!current || current.efforts.includes("off")) ? "off" : level;
  const effort =
    (current && !current.efforts.includes(wanted) ? null : wanted) ??
    current?.defaultEffort ??
    (data.thinking?.enabled ? "on" : null);
  return {
    model: text(data.default_model),
    effort,
    effortSetting: disabled
      ? "off"
      : (level ?? (data.thinking?.enabled ? "on" : null)),
    hasEffort: true,
    models,
    efforts: current?.efforts ?? ["off", "low", "medium", "high", "max"],
    edit(change) {
      const edits = [];
      const next = models.find(
        (row) => row.id === (change.model ?? activeModel),
      );
      if ("model" in change) {
        if (
          change.model &&
          models.length &&
          !next &&
          !home.initial?.models.some((row) => row.id === change.model)
        )
          throw problem(
            "Choose a model key from this Kimi config or the agent’s model list.",
          );
        edits.push([["default_model"], change.model]);
      }
      if ("effort" in change) {
        const value = change.effort;
        if (value && next && !next.efforts.includes(value))
          throw problem("This model does not offer that thinking level.");
        edits.push([
          ["thinking", "enabled"],
          value === null ? null : value !== "off",
        ]);
        if (value !== "off")
          edits.push([["thinking", "effort"], value === "on" ? null : value]);
      }
      return edits;
    },
  };
}

// An ACP profile is composed first, followed by the shared home patch. The
// last matching config replaces the entry, including its provider.
export function dshIndex(rows, id) {
  return rows.findLastIndex(
    (row) =>
      row?.id === id &&
      !Object.hasOwn(row, "insert") &&
      (!row.name || row.name === "@deepseek-ai/dsh-" + id) &&
      Object.hasOwn(row, "config"),
  );
}

export function dshSelectionId(layers) {
  const config = dshConfig(layers, "acp");
  return text(config.provider) || text(config.model)
    ? "acp"
    : "agent-default-model";
}

function dshConfig(layers, id) {
  let config = {};
  for (const layer of layers) {
    for (const row of Array.isArray(layer?.insert) ? layer.insert : [layer]) {
      if (row?.id !== id || (row.name && row.name !== "@deepseek-ai/dsh-" + id))
        continue;
      if (row.disabled) config = {};
      else if (record(row.config)) config = { ...config, ...row.config };
    }
  }
  return config;
}

// DeepSeek also accepts routes inserted individually into the profile.
// A later patch with just the entry ID can update or disable one of them.
function deepseekRoutes(layers) {
  const dictionary = layers[dshIndex(layers, "llm-pi-ai")]?.config?.providers;
  const routes = new Map(entries(dictionary));
  const providers = new Map();
  const plugin = "@deepseek-ai/dsh-llm-pi-ai/provider";
  for (const layer of layers) {
    for (const row of Array.isArray(layer?.insert) ? layer.insert : [layer]) {
      if (!text(row?.id) || (row.name && row.name !== plugin)) continue;
      if (row.name === plugin || providers.has(row.id))
        providers.set(row.id, { ...providers.get(row.id), ...row });
    }
  }
  for (const { config, disabled } of providers.values()) {
    const provider = text(config?.provider);
    if (provider && !disabled) routes.set(provider, config);
  }
  return routes;
}

function deepseek(rows, layers) {
  const selectionId = dshSelectionId(layers);
  const index = dshIndex(rows, selectionId);
  if (index >= 0 && !record(rows[index].config))
    throw problem(
      "The DeepSeek default model config must be a mapping. Use the file editor.",
    );
  const config = dshConfig(layers, selectionId);
  const provider = text(config.provider);
  const model = text(config.model);
  const models = [];
  for (const [key, route] of deepseekRoutes(layers)) {
    for (const item of [
      ...list(route?.models),
      ...entries(route?.modelOverrides).map(([id, entry]) => ({
        ...entry,
        id,
      })),
    ]) {
      const id = text(item?.id) ?? text(item);
      if (!id) continue;
      // A YAML “off:” with no wire spelling is a supported level. An
      // absent declaration inherits the installed catalog, false disables it.
      const declared = item.reasoningEfforts;
      const efforts = ["off", "minimal", ...standard, "max"].filter(
        (key) =>
          text(declared?.[key]) || (key === "off" && declared?.off === null),
      );
      const level =
        text(route.reasoning) ?? (efforts.includes("off") ? "off" : null);
      const selected =
        declared === undefined || efforts.includes(level) ? level : null;
      if (!selected && efforts.length) efforts.unshift("");
      models.push({
        id: modelId(key, id),
        name: (text(item.name) ?? id) + " (" + key + ")",
        efforts,
        disabled: declared === false,
        defaultEffort: selected,
      });
    }
  }
  const current = model && provider ? modelId(provider, model) : null;
  const choice = models.find((row) => row.id === current);
  return {
    model,
    provider,
    current,
    models,
    hasEffort: selectionId !== "acp",
    effortSetting: selectionId === "acp" ? null : text(config.reasoningEffort),
    effort:
      (selectionId === "acp" ? null : text(config.reasoningEffort)) ??
      choice?.defaultEffort,
    efforts: choice?.efforts ?? [],
    edit(change) {
      const next = { ...config, ...change };
      if (!text(next.provider) || !text(next.model))
        throw problem("DeepSeek requires a provider and model ID.");
      const offered = models.find(
        (row) => row.id === modelId(next.provider, next.model),
      );
      const effort =
        "effort" in change ? change.effort : config.reasoningEffort;
      if (
        effort &&
        (offered?.disabled ||
          (offered?.efforts.length && !offered.efforts.includes(effort)))
      )
        throw problem(
          "That reasoning effort is unavailable for this DeepSeek model. Clear it to use the provider default.",
        );
      if ("effort" in change) {
        delete next.effort;
        if (change.effort) next.reasoningEffort = change.effort;
        else delete next.reasoningEffort;
      }
      if (index < 0)
        return [[[rows.length], { id: selectionId, config: next }]];
      return Object.entries(change).map(([key, value]) => [
        [index, "config", key === "effort" ? "reasoningEffort" : key],
        value,
      ]);
    },
  };
}

function openCode(data) {
  const object = record(data.model);
  const [model, suffix] = object
    ? [
        data.model.providerID && data.model.model
          ? data.model.providerID + "/" + data.model.model
          : null,
        text(data.model.variant),
      ]
    : (text(data.model) ?? "").split("#");
  const primary = data.default_agent || "build";
  const agent = data.agent?.[primary];
  const second = object || !!suffix || !!data.providers || !!data.agents;
  const effort =
    suffix || (agent?.model === model ? text(agent.variant) : null);
  const models = [];
  for (const [provider, route] of entries(data.providers ?? data.provider)) {
    for (const [id, item] of entries(route?.models)) {
      const efforts = entries(item?.variants)
        .filter(([, v]) => !v?.disabled)
        .map(([key]) => key);
      models.push({
        id: provider + "/" + id,
        name: item?.name && item.name + " (" + provider + ")",
        efforts,
      });
    }
  }
  return {
    model: model || null,
    effort,
    models,
    hasEffort: true,
    efforts: models.find((row) => row.id === model)?.efforts ?? [],
    edit(change) {
      const name = "model" in change ? change.model : model;
      const variant = "effort" in change ? change.effort : effort;
      if (name && !/^[^/#]+\/[^#]+$/.test(name))
        throw problem("Enter the OpenCode model as provider/model.");
      if (!name && variant)
        throw problem("Choose a model before setting its variant.");
      if (object) {
        if (!name)
          throw problem("Use the file editor to remove this model object.");
        const slash = name.indexOf("/");
        return [
          [["model", "providerID"], name.slice(0, slash)],
          [["model", "model"], name.slice(slash + 1)],
          [["model", "variant"], variant],
        ];
      }
      if (second) return [[["model"], variant ? name + "#" + variant : name]];
      const edits = [[["model"], name]];
      if ("effort" in change || effort) {
        if (agent?.model && agent.model !== model)
          throw problem(
            "The primary OpenCode agent has its own model. Use the file editor.",
          );
        if (variant || agent?.model === model)
          edits.push([["agent", primary, "model"], name]);
        edits.push([["agent", primary, "variant"], variant]);
      }
      return edits;
    },
  };
}

function kiro(data) {
  const model = text(data["chat.defaultModel"]);
  const defaults = data["chat.modelDefaults"];
  const effortPath = (id) => {
    if (!id) return null;
    const options = defaults?.[id];
    const field =
      options?.output_config?.effort !== undefined
        ? "output_config"
        : options?.reasoning?.effort !== undefined
          ? "reasoning"
          : /^claude-/i.test(id)
            ? "output_config"
            : /^gpt-/i.test(id)
              ? "reasoning"
              : null;
    return field && ["chat.modelDefaults", id, field, "effort"];
  };
  const modelPath = ["chat.defaultModel"];
  return fields(data, modelPath, effortPath(model), {
    hasEffort: true,
    effortPerModel: true,
    models: entries(defaults).map(([id]) => ({
      id,
      defaultEffort: text(get(data, effortPath(id))),
    })),
    edit(change) {
      const path = effortPath("model" in change ? change.model : model);
      if ("effort" in change && !path)
        throw problem(
          "Choose a Kiro model with known reasoning settings or use the file editor.",
        );
      return fields(data, modelPath, path).edit(change);
    },
  });
}

function providerModels(data) {
  return entries(data.providers).flatMap(([provider, entry]) =>
    list(entry?.models).map((row) => ({
      id: row?.model && provider + "/" + row.model,
      name: row?.displayName,
      efforts: levels(row?.capabilities?.thinking?.supportedEffortLevels),
    })),
  );
}

function qoder(data) {
  const path = (model) => [
    "model",
    "preferences",
    model,
    "reasoning",
    "effort",
  ];
  const current = text(data.model?.name);
  const base = fields(data, ["model", "name"], ["model", "reasoningEffort"]);
  const effortFor = (id) => text(get(data, path(id))) ?? base.effort;
  return {
    ...base,
    models: [
      ...providerModels(data),
      ...entries(data.model?.preferences).map(([id]) => ({ id })),
    ].map((row) => ({ ...row, defaultEffort: effortFor(row.id) })),
    effortPerModel: true,
    effort: effortFor(current),
    edit(change) {
      const edits = base.edit(change);
      const model = "model" in change ? change.model : current;
      if (model && "effort" in change) edits.push([path(model), change.effort]);
      return edits;
    },
  };
}

export function nativeSettings(home, target, data, layers) {
  switch (home.type) {
    case "claude":
      return claude(data, home);
    case "kimi":
      return kimi(data, home);
    case "kiro":
      return kiro(data);
    case "auggie":
      return fields(data, ["defaultModel"], ["defaultThinkingLevel"], {
        efforts: ["off", "minimal", ...standard],
      });
    case "dsh":
      return deepseek(data, layers);
    case "opencode":
      return openCode(data);
    case "gemini":
    case "qwen": {
      const models = [
        ...providerModels(data),
        ...entries(data.modelProviders).flatMap(([, rows]) =>
          list(rows).map((row) => ({ id: row?.id, name: row?.name })),
        ),
      ];
      const thinking =
        data.model?.thinkingLevel !== undefined
          ? ["model", "thinkingLevel"]
          : data.model?.reasoningEffort !== undefined
            ? ["model", "reasoningEffort"]
            : null;
      return fields(
        data,
        typeof data.model === "string" ? ["model"] : ["model", "name"],
        thinking,
        { models },
      );
    }
    case "agy":
      return fields(data, ["model"], null, {
        models: entries(data.customModelsConfig?.customModels).map(
          ([id, row]) => ({ id, name: row?.modelName }),
        ),
      });
    case "codebuddy":
      return fields(data, ["model"], null);
    case "copilot":
      return fields(data, ["model"], ["effortLevel"], { efforts: standard });
    case "qoder":
      return qoder(data);
    case "cursor": {
      const base = fields(data, ["model", "modelId"], null);
      return {
        ...base,
        edit({ model }) {
          if (!model) throw problem("Choose a Cursor model or enter auto.");
          return [
            ...["modelId", "displayModelId", "displayName"].map((key) => [
              ["model", key],
              model,
            ]),
            [["hasChangedDefaultModel"], true],
          ];
        },
      };
    }
    case "droid": {
      const names = new Map();
      const models = list(data.customModels).map((row) => {
        const name = text(row?.displayName) ?? text(row?.model);
        const slug = name?.replace(/\s+/g, "-");
        const index = names.get(slug) ?? 0;
        names.set(slug, index + 1);
        return {
          id: text(row?.id) ?? (slug && "custom:" + slug + "-" + index),
          name,
          defaultEffort: row?.reasoningEffort,
        };
      });
      const path =
        data.sessionDefaultSettings?.model || !data.model
          ? ["sessionDefaultSettings", "model"]
          : ["model"];
      const base = fields(
        data,
        path,
        ["sessionDefaultSettings", "reasoningEffort"],
        { models },
      );
      return {
        ...base,
        effortSetting: base.effort,
        effort:
          base.effort ??
          text(models.find((row) => row.id === base.model)?.defaultEffort),
      };
    }
    case "vibe":
      return fields(data, ["active_model"], null, {
        models: list(data.models).map((row) => ({
          id: row?.alias ?? row?.name,
        })),
      });
    case "hermes":
      return fields(
        data,
        [
          "model",
          data.model?.default || !data.model?.model ? "default" : "model",
        ],
        ["agent", "reasoning_effort"],
        {
          efforts: ["none", "minimal", ...standard],
        },
      );
    case "goose": {
      const provider =
        text(home.env("GOOSE_PROVIDER")) ??
        text(data.active_provider) ??
        text(data.GOOSE_PROVIDER);
      const model =
        provider && (data.providers || data.active_provider)
          ? ["providers", provider, "model"]
          : ["GOOSE_MODEL"];
      const base = fields(data, model, ["GOOSE_THINKING_EFFORT"], {
        efforts: ["off", "low", "medium", "high", "max"],
      });
      return { ...base, model: base.model ?? text(data.GOOSE_MODEL) };
    }
    case "custom":
      return fields(data, target.mapping.model, target.mapping.effort);
    default:
      throw problem("This agent does not have a native config adapter.");
  }
}
