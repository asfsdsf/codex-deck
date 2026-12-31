import { isDeepStrictEqual } from "node:util";
import { applyEdits, getNodeValue, modify, parseTree } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import { isScalar, parseDocument } from "yaml";
import { problem } from "./files.mjs";

export const record = (v) =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v);
export const get = (data, path) =>
  path?.reduce(
    (value, key) =>
      value && Object.hasOwn(value, key) ? value[key] : undefined,
    data,
  );

function uniqueKeys(node) {
  if (node.type === "object") {
    const keys = node.children.map((child) => child.children[0].value);
    if (new Set(keys).size !== keys.length)
      throw problem("Remove duplicate JSON keys before editing.");
  }
  node.children?.forEach(uniqueKeys);
}

// Parser errors often quote a line including credentials. Only send the
// format and position back to the browser, never the line or parser message.
export function parseNative(input, format, sequence = false) {
  const text = input.replace(/^\uFEFF/, "");
  let data, doc;
  try {
    if (format === "toml") {
      data = parseToml(text, { integersAsBigInt: "asNeeded", maxDepth: 100 });
    } else if (format === "yaml") {
      doc = parseDocument(text, { prettyErrors: false, intAsBigInt: true });
      const issue = doc.errors[0] ?? doc.warnings[0];
      if (issue)
        throw problem(
          "Invalid or unsupported YAML near character " +
            (issue.pos[0] + 1) +
            ".",
        );
      if (!doc.contents) doc.contents = doc.createNode(sequence ? [] : {});
      data = doc.toJS({ maxAliasCount: 0 });
    } else {
      const errors = [];
      const tree = parseTree(text, errors, {
        disallowComments: format === "json",
        allowTrailingComma: format === "jsonc",
      });
      if (!tree || errors.length)
        throw problem(
          "Invalid " +
            format.toUpperCase() +
            " near character " +
            ((errors[0]?.offset ?? 0) + 1) +
            ".",
        );
      uniqueKeys(tree);
      data = getNodeValue(tree);
    }
  } catch (error) {
    if (error.code === "invalid-input") throw error;
    const line = Number.isInteger(error.line) ? " near line " + error.line : "";
    throw problem(
      "Invalid or unsupported " + format.toUpperCase() + line + ".",
    );
  }
  if (sequence ? !Array.isArray(data) : !record(data))
    throw problem(
      sequence
        ? "DeepSeek patches must be a YAML list."
        : "The agent config must be an object.",
    );
  return {
    data,
    doc,
    format,
    text,
    bom: input.startsWith("\uFEFF") ? "\uFEFF" : "",
  };
}

function manual() {
  return problem(
    "This layout cannot be edited without changing other settings. Use the file editor instead.",
  );
}

// Only touch ordinary scalar lines in TOML. Verify the entire result against
// the parsed input below, so quoted keys, inline tables or multiline values
// can never trick a line match into changing something else.
function editToml(text, path, value, eol) {
  const lines = text.split(/\r?\n/);
  const key = path.at(-1);
  if (!path.every((part) => /^[\w-]+$/.test(part))) throw manual();
  let start = 0;
  if (path.length > 1) {
    const header = "[" + path.slice(0, -1).join(".") + "]";
    start = lines.findIndex((line) => line.split("#")[0].trim() === header) + 1;
    if (!start) {
      if (value === null) throw manual();
      return (
        text.trimEnd() +
        eol +
        eol +
        header +
        eol +
        key +
        " = " +
        JSON.stringify(value) +
        eol
      );
    }
  }
  let end = start;
  while (end < lines.length && !/^\s*\[/.test(lines[end])) {
    const row =
      /^(\s*([\w-]+)\s*=\s*)(?:"(?:[^"\\]|\\.)*"|'[^']*'|true|false)(\s*(?:#.*)?)$/.exec(
        lines[end],
      );
    if (row?.[2] === key) {
      if (value !== null) lines[end] = row[1] + JSON.stringify(value) + row[3];
      else if (row[3].trim()) lines[end] = row[3].trimStart();
      else lines.splice(end, 1);
      return lines.join(eol);
    }
    end++;
  }
  if (value === null) throw manual();
  lines.splice(start, 0, key + " = " + JSON.stringify(value));
  return lines.join(eol);
}

function editYaml(doc, text, edits, eol) {
  // Existing string scalars can be replaced in place, retaining even the
  // spelling of unrelated YAML. Use the syntax tree for structural edits.
  const spans = edits.map(([path, value]) => ({
    node: doc.getIn(path, true),
    value,
  }));
  if (
    spans.every(
      ({ node, value }) =>
        isScalar(node) &&
        node.range &&
        !node.tag &&
        !node.anchor &&
        typeof value === "string" &&
        !/[\r\n]/.test(node.source),
    )
  ) {
    for (const { node, value } of spans.sort(
      (a, b) => b.node.range[0] - a.node.range[0],
    )) {
      text =
        text.slice(0, node.range[0]) +
        JSON.stringify(value) +
        text.slice(node.range[1]);
    }
    return text;
  }
  if (Array.isArray(doc.contents.items)) doc.contents.flow = false;
  for (const [path, value] of edits) {
    if (value === null) doc.deleteIn(path);
    else doc.setIn(path, doc.createNode(value));
  }
  return doc.toString({ lineWidth: 0 }).replace(/\n/g, eol);
}

function assign(data, path, value) {
  let parent = data;
  for (const key of path.slice(0, -1)) {
    if (!Object.hasOwn(parent, key))
      parent[key] = Object.create(Object.getPrototypeOf(parent));
    if (!record(parent[key]) && !Array.isArray(parent[key])) throw manual();
    parent = parent[key];
  }
  if (value === null) delete parent[path.at(-1)];
  else parent[path.at(-1)] = value;
}

export function patchNative(parsed, changes) {
  const { text, format, bom, data, doc } = parsed;
  const edits = changes.filter(
    ([path, value]) => (get(data, path) ?? null) !== value,
  );
  if (!edits.length) return bom + text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  let next = text;
  try {
    const expected = parseNative(text, format, Array.isArray(data)).data;
    for (const [path, value] of edits) {
      if (
        path.some((key) =>
          ["__proto__", "constructor", "prototype"].includes(key),
        )
      )
        throw manual();
      const old = get(data, path);
      if (
        old != null &&
        (typeof old === "object" ||
          (value !== null && typeof old !== typeof value))
      )
        throw manual();
      assign(expected, path, value);
    }
    if (doc) next = editYaml(doc, text, edits, eol);
    else
      for (const [path, value] of edits) {
        if (format === "toml") next = editToml(next, path, value, eol);
        else
          next = applyEdits(
            next,
            modify(next, path, value ?? undefined, {
              formattingOptions: {
                insertSpaces: !/\n\t/.test(text),
                tabSize: text.match(/\n( +)"/)?.[1].length ?? 2,
                eol,
              },
            }),
          );
      }
    if (
      !isDeepStrictEqual(
        parseNative(next, format, Array.isArray(data)).data,
        expected,
      )
    )
      throw manual();
  } catch {
    throw manual();
  }
  return bom + next;
}
