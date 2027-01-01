import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type APIRequestContext } from "@playwright/test";

const mockAgentEntry = join(process.cwd(), "tests/helpers/mock-acp-agent.mjs");

export async function addMockAgentHome(
  request: APIRequestContext,
  baseURL: string,
  homeDir: string,
) {
  const call = async (method: string, params: unknown) => {
    const response = await request.post(
      `${baseURL}/api/plugins/services/codex-deck.agents/${method}`,
      { data: { params } },
    );
    expect(response.ok(), await response.text()).toBeTruthy();
    return (await response.json()).result;
  };
  await call("saveSettings", {
    settings: {
      homes: [
        {
          id: "demo",
          label: "Demo Agent",
          type: "custom",
          command: process.execPath,
          args: [mockAgentEntry],
          path: homeDir,
          homeEnv: "MOCK_ACP_HOME",
        },
      ],
    },
  });
  return call;
}

export async function configureMockAgentDefaults(
  request: APIRequestContext,
  baseURL: string,
  agentDir: string,
) {
  await writeFile(
    join(agentDir, "config.json"),
    JSON.stringify({ model: "fast", effort: "low" }),
  );
  const config = await request.put(
    baseURL + "/api/plugins/codex-deck.agent-config/config",
    {
      data: {
        config: {
          custom: {
            demo: {
              homeEnv: "MOCK_ACP_HOME",
              file: "config.json",
              model: "model",
              effort: "effort",
            },
          },
        },
      },
    },
  );
  expect(config.ok(), await config.text()).toBeTruthy();
}
