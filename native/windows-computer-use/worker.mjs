// The trusted compiler runs in Node. Only the output runs in QuickJS, which
// has no Node globals, module loader, network or file access. The owning MCP
// process can terminate this worker even during an infinite loop.
import {
  parentPort,
  receiveMessageOnPort,
  workerData,
} from "node:worker_threads";
import { readFileSync } from "node:fs";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import variant from "@jitl/quickjs-wasmfile-release-sync";
import ts from "typescript";

const runtime = (file) =>
  readFileSync(
    new URL(
      "../computer-use/Sources/CodexDeckCU/Runtime/" + file,
      import.meta.url,
    ),
    "utf8",
  )
    .trim()
    .replace(/;$/, "");
const compile = Function("ts", "return (" + runtime("compiler.js") + ")")(ts);
const module = await newQuickJSWASMModuleFromVariant(variant);
const context = module.newContext();
context.runtime.setMemoryLimit(96 * 1024 * 1024);
context.runtime.setMaxStackSize(512 * 1024);
let output, bytes;
const { signal, pipe } = workerData;
// The same synchronous JSON bridge is used by Deck's JavaScriptCore runtime.
// Only the worker waits here. The MCP thread remains available for cancellation.
const dispatch = context.newFunction("dispatch", (input) => {
  const request = context.getString(input);
  if (request.length > 512 * 1024) throw Error("Request too large");
  Atomics.store(signal, 0, 0);
  parentPort.postMessage({ request });
  Atomics.wait(signal, 0, 0);
  return context.newString(receiveMessageOnPort(pipe).message);
});
const emit = context.newFunction("emit", (value) => {
  const json = context.getString(value);
  bytes += Buffer.byteLength(json);
  if (bytes > 20 * 1024 * 1024 || output.length >= 256)
    throw Error("Too much output. Inspect fewer items.");
  const part = JSON.parse(json);
  if (part.type === "text" && typeof part.text === "string")
    output.push({ type: "text", text: part.text });
  else if (
    part.type === "image" &&
    part.mimeType === "image/png" &&
    typeof part.data === "string"
  )
    output.push({ type: "image", mimeType: part.mimeType, data: part.data });
});
const init = context.unwrapResult(
  context.evalCode(
    readFileSync(new URL("./cua.js", import.meta.url), "utf8")
      .trim()
      .replace(/;$/, ""),
  ),
);
context
  .unwrapResult(context.callFunction(init, context.undefined, dispatch, emit))
  .dispose();
for (const handle of [init, dispatch, emit]) handle.dispose();
parentPort.on("message", (code) => {
  output = [];
  bytes = 0;
  try {
    const promise = context.unwrapResult(context.evalCode(compile(code)));
    try {
      context.unwrapResult(context.runtime.executePendingJobs());
      context.unwrapResult(context.getPromiseState(promise)).dispose();
    } finally {
      promise.dispose();
    }
    parentPort.postMessage({
      content: output.length ? output : [{ type: "text", text: "Done." }],
    });
  } catch (error) {
    parentPort.postMessage({
      isError: true,
      content: [{ type: "text", text: String(error.message || error) }],
    });
  }
});
