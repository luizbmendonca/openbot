// A real MCP server over stdio (SDK StdioServerTransport) for tests of local command connections.
// Options: --pids <file> appends this process's pid when it starts; --exit-early writes to stderr
// (including FAKE_TOKEN's value, to check that Bastion redacts it) and exits before answering.
// --report <file> writes the arguments, working folder, HOME, LOG_LEVEL and LANG it got, as JSON.
// --schemaless lists tools whose input schema has no "type" (as server-filesystem 2025.8.21 does).
// The env_status tool reports whether FAKE_TOKEN is set, never its value.
import { appendFileSync, writeFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};

const pids = option("--pids");
if (pids) appendFileSync(pids, `${process.pid}\n`);
const report = option("--report");
if (report) {
  writeFileSync(
    report,
    JSON.stringify({
      args,
      cwd: process.cwd(),
      home: process.env.HOME ?? null,
      logLevel: process.env.LOG_LEVEL ?? null,
      lang: process.env.LANG ?? null,
    }),
  );
}

if (args.includes("--exit-early")) {
  process.stderr.write(`fatal: could not start with token ${process.env.FAKE_TOKEN ?? "(none)"}\n`);
  process.exit(3);
}

const server = new McpServer({ name: "fake-stdio", version: "1.0.0" });
server.registerTool(
  "env_status",
  {
    description: "Reports whether FAKE_TOKEN is set (never its value).",
    annotations: { readOnlyHint: true },
  },
  async () => ({
    content: [
      { type: "text", text: process.env.FAKE_TOKEN ? "FAKE_TOKEN is set" : "FAKE_TOKEN is unset" },
    ],
  }),
);
server.registerTool(
  "list_items",
  { description: "Lists items.", annotations: { readOnlyHint: true } },
  async () => ({ content: [{ type: "text", text: JSON.stringify({ items: ["a", "b"] }) }] }),
);
server.registerTool(
  "delete_item",
  { description: "Deletes an item.", annotations: { destructiveHint: true } },
  async () => ({ content: [{ type: "text", text: "deleted" }] }),
);

if (args.includes("--schemaless")) {
  server.server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "list_items",
        description: "Lists items.",
        inputSchema: { $schema: "http://json-schema.org/draft-07/schema#" },
        annotations: { readOnlyHint: true },
      },
    ],
  }));
}

await server.connect(new StdioServerTransport());
