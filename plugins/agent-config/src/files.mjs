import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, realpath, rename, unlink } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  normalize,
  parse,
  relative as pathRelative,
} from "node:path";

const LIMIT = 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function problem(message, code = "invalid-input") {
  return Object.assign(new Error(message), { code });
}

export function conflict() {
  return problem(
    "The agent home or its config changed. Reload before saving.",
    "conflict",
  );
}

export function digest(...parts) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

// Never turn a relative or empty environment override into the default home.
export function absolute(value, source) {
  if (
    typeof value !== "string" ||
    !isAbsolute(value) ||
    value !== value.trim() ||
    /[\x00-\x1f]/.test(value) ||
    (process.platform === "win32" &&
      !/^(?:[a-z]:[\\/]|\\\\[^?.])/i.test(value)) ||
    value.split(/[\\/]/).includes("..") ||
    normalize(value) === parse(value).root
  )
    throw problem(
      "Choose an absolute directory for " +
        source +
        " in the agent home settings.",
    );
  return normalize(value);
}

async function stat(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export async function exists(path) {
  return (await stat(path)) !== null;
}

// Only these system aliases are expected to differ from their canonical
// paths. A redirect anywhere else could select a different agent's files.
function canonicalDirectory(directory, resolved) {
  if (process.platform === "darwin" && /^\/(tmp|var|etc)\//.test(directory))
    directory = "/private" + directory;
  if (pathRelative(directory, resolved) !== "")
    throw problem(
      "An agent config folder points through a link. Choose its real directory in the home settings.",
    );
  return resolved;
}

export async function readFileAt(
  root,
  relative,
  { optionalFolder = false } = {},
) {
  const segments = relative.split("/");
  if (
    segments.some(
      (part) => !part || part === "." || part === ".." || /[\\:\0]/.test(part),
    )
  )
    throw problem("Invalid agent config filename.");
  const filename = segments.pop();
  let directory = absolute(root, "this agent");
  const parents = [];
  for (const part of ["", ...segments]) {
    directory = join(directory, part);
    const info = await stat(directory);
    if (optionalFolder && !info && part) return null;
    if (!info || info.isSymbolicLink() || !info.isDirectory())
      throw problem(
        "The agent config folder must be an existing directory without links. Check " +
          directory +
          ".",
      );
    directory = canonicalDirectory(directory, await realpath(directory));
    parents.push([info.dev, info.ino]);
  }
  const path = join(directory, filename);
  const before = await stat(path);
  if (!before)
    return { path, text: null, revision: digest(root, path, parents, null) };
  if (!before.isFile() || before.nlink !== 1)
    throw problem(
      "Only regular agent config files without symbolic or hard links can be edited.",
    );
  const handle = await open(
    path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const info = await handle.stat();
    if (
      info.dev !== before.dev ||
      info.ino !== before.ino ||
      !info.isFile() ||
      info.nlink !== 1
    )
      throw conflict();
    if (info.size > LIMIT) throw problem("The config file exceeds 1 MiB.");
    const content = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < content.length) {
      const { bytesRead } = await handle.read(
        content,
        offset,
        content.length - offset,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size || (await handle.stat()).ctimeMs !== info.ctimeMs)
      throw conflict();
    let text;
    try {
      text = decoder.decode(content.subarray(0, offset));
    } catch {
      throw problem("The config file must be UTF-8.");
    }
    return {
      path,
      text,
      revision: digest(
        root,
        path,
        parents,
        info.dev,
        info.ino,
        info.mode,
        info.ctimeMs,
        text,
      ),
    };
  } finally {
    await handle.close();
  }
}

export function checkSize(text) {
  if (
    typeof text !== "string" ||
    !text.trim() ||
    text.includes("\0") ||
    Buffer.byteLength(text) > LIMIT
  )
    throw problem("Enter a nonempty UTF-8 config up to 1 MiB.");
}

// The caller holds the Agents home lock. Re-resolve all inputs immediately
// before committing, including any layers which select the effective file.
export async function replace(file, text, check) {
  checkSize(text);
  const temporary = join(
    dirname(file.path),
    "." + basename(file.path) + ".deck-" + randomUUID(),
  );
  const handle = await open(temporary, "wx", 0o600);
  try {
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await check();
    if (file.text === null) {
      // Create exclusively. Never replace a file the agent just created.
      await link(temporary, file.path).catch((error) => {
        if (error.code === "EEXIST") throw conflict();
        throw error;
      });
    } else {
      await rename(temporary, file.path);
    }
  } finally {
    await unlink(temporary).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}
