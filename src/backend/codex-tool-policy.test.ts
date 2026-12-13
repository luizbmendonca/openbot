// @vitest-environment node
import { expect, it, vi } from "vitest";
import type { AgentClient } from "./agent-client";
import { AppServerError } from "./app-server-client";
import { COMPUTER_USE_PLUGIN, desktopCodexConfig, verifyCodexTools } from "./codex-tool-policy";

const spoof = "computer-use@local-test";
function rpc(handler: (method: string, params: unknown) => unknown) {
  return {
    request: vi.fn(async (method: string, params: unknown) => handler(method, params)),
  } as unknown as AgentClient;
}
it("preserves the installed bundled Computer Use capability when permitted alongside host tools", async () => {
  const client = rpc((method, params) => {
    if (method === "config/read")
      return {
        config: {
          mcp_servers: { "test.with.dots": { enabled: true } },
          plugins: { [spoof]: { enabled: true } },
        },
      };
    expect(params).toMatchObject({ marketplaceKinds: ["local"], forceRefetch: false });
    return {
      marketplaces: [
        {
          plugins: [
            { id: spoof, installed: true, enabled: true },
            { id: COMPUTER_USE_PLUGIN, installed: true, enabled: true },
          ],
        },
      ],
    };
  });
  const yes = await desktopCodexConfig(client, "/fixture", true);
  expect(yes.web_search).toBe("disabled");
  expect(yes.agents).toEqual({ enabled: false });
  expect(yes.features).toMatchObject({
    apps: false,
    hooks: false,
    code_mode_host: true,
    code_mode: false,
    goals: false,
    image_generation: false,
    plugins: true,
    computer_use: true,
  });
  expect(yes.features).not.toHaveProperty("shell_tool");
  expect(yes.mcp_servers).toEqual({ "test.with.dots": { enabled: false } });
  expect(yes.plugins).toEqual({
    [spoof]: { enabled: false },
    [COMPUTER_USE_PLUGIN]: { enabled: true },
  });
  const no = await desktopCodexConfig(client, "/fixture", false);
  expect(no.features).toMatchObject({ plugins: false, computer_use: false });
});
it("checks every catalog page, its provenance and resources before permitting a turn", async () => {
  const genuine = {
    name: "computer-use",
    pluginId: COMPUTER_USE_PLUGIN,
    runtimeStatus: "connected",
    tools: { device: {} },
    resources: [],
    resourceTemplates: [],
  };
  const inactive = {
    name: "fixture",
    runtimeStatus: "disabled",
    tools: {},
    resources: [],
    resourceTemplates: [],
  };
  for (const [entry, permitted] of [
    [genuine, true],
    [{ ...genuine, pluginId: spoof }, false],
    [{ ...inactive, resources: [{ name: "foreign" }] }, false],
  ] as const) {
    const client = rpc((_, params) =>
      (params as { cursor?: string }).cursor
        ? { data: [entry], nextCursor: null }
        : { data: [inactive], nextCursor: "second" },
    );
    const check = verifyCodexTools(client, "test", true);
    if (permitted) await expect(check).resolves.toBeUndefined();
    else await expect(check).rejects.toThrow("outside");
  }
});

it("reports an unsupported catalog method before allowing the conversation", async () => {
  const old = rpc(() => {
    throw new AppServerError("Method not found", -32601);
  });
  await expect(desktopCodexConfig(old, "/fixture", false)).rejects.toThrow(
    /config\/read.+Update the Codex CLI/,
  );
  await expect(verifyCodexTools(old, "thread", false)).rejects.toThrow(
    /mcpServerStatus\/list.+Update the Codex CLI/,
  );
});
