import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import {
  codexProxyEnvironment,
  equalCodexProxyConfig,
  hasCodexProxyEnvironment,
} from "../../api/codex-proxy";

test("configured proxies override both spellings without changing inherited variables", () => {
  const inherited = {
    http_proxy: "http://shell-proxy:7890",
    HTTPS_PROXY: "http://shell-proxy:7890",
    no_proxy: "shell-only",
    ALL_PROXY: "socks5://shell-proxy:7891",
  };
  const env = {
    ...inherited,
    ...codexProxyEnvironment({
      httpProxy: " http://config-proxy:7890 ",
      noProxy: "localhost",
    }),
  };
  assert.equal(env.http_proxy, "http://config-proxy:7890");
  assert.equal(env.HTTP_PROXY, "http://config-proxy:7890");
  assert.equal(env.NO_PROXY, "localhost");
  assert.equal(env.no_proxy, "localhost");
  assert.equal(env.HTTPS_PROXY, inherited.HTTPS_PROXY);
  assert.equal(env.ALL_PROXY, inherited.ALL_PROXY);
  assert.equal(inherited.http_proxy, "http://shell-proxy:7890");
});

test("No proxy spawns a dedicated server without inherited or saved proxies", () => {
  const saved = { httpProxy: "http://saved:7890", noProxy: "localhost" };
  const direct = { ...saved, disabledForHome: true };
  assert.equal(equalCodexProxyConfig(saved, direct), false);
  assert.equal(
    equalCodexProxyConfig(undefined, { disabledForHome: false }),
    true,
  );
  const env = codexProxyEnvironment(direct);
  assert.equal(hasCodexProxyEnvironment(env), true);

  const inherited = { ...process.env };
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"]) {
    inherited[key] = inherited[key.toLowerCase()] = "http://shell:7890";
  }
  const child = execFileSync(
    process.execPath,
    [
      "-e",
      "console.log(JSON.stringify(Object.entries(process.env).filter(([key]) => /^(http|https|all|no)_proxy$/i.test(key))))",
    ],
    { env: { ...inherited, ...env }, encoding: "utf8" },
  );
  const proxies = Object.fromEntries(JSON.parse(child));
  assert.equal(proxies.NO_PROXY, "*");
  if (process.platform !== "win32") assert.equal(proxies.no_proxy, "*");
  assert.deepEqual(
    Object.keys(proxies).filter((key) => !/^no_proxy$/i.test(key)),
    [],
  );
  assert.equal(inherited.HTTPS_PROXY, "http://shell:7890");
});
