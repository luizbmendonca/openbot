import { APP_NAME } from "../shared/branding";

/*
 * The browser tools an agent is offered, apart from the browser itself: browser-host.ts needs
 * Electron's windows, and the services that only declare these tools must also load without it
 * (the test port, scripts/memory-port.ts, runs them with no Electron app).
 */

export const OPENBOT_BROWSER_NAMESPACE = "openbot_browser";

export const BROWSER_DYNAMIC_TOOLS = [
  {
    type: "namespace",
    name: OPENBOT_BROWSER_NAMESPACE,
    description: `Operate ${APP_NAME}'s private, persistent local browser.`,
    tools: [
      functionTool("open", "Open an HTTP(S) URL in a new tab.", {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"],
        additionalProperties: false,
      }),
      functionTool("list_tabs", "List the browser tabs.", emptySchema()),
      functionTool("snapshot", "Read a page and obtain current element references.", {
        type: "object",
        properties: { tabId: { type: "string" } },
        required: ["tabId"],
        additionalProperties: false,
      }),
      functionTool("act", "Click, type, press a key, scroll, navigate back/forward, or reload.", {
        type: "object",
        properties: {
          tabId: { type: "string" },
          revision: { type: "integer" },
          action: {
            type: "object",
            properties: {
              type: {
                type: "string",
                enum: ["click", "type", "key", "scroll", "back", "forward", "reload"],
              },
              ref: { type: "string" },
              text: { type: "string" },
              submit: { type: "boolean" },
              key: { type: "string" },
              deltaY: { type: "number" },
            },
            required: ["type"],
            additionalProperties: false,
          },
        },
        required: ["tabId", "revision", "action"],
        additionalProperties: false,
      }),
      functionTool("screenshot", "Capture the visible page as an image.", {
        type: "object",
        properties: { tabId: { type: "string" } },
        required: ["tabId"],
        additionalProperties: false,
      }),
      functionTool("close_tab", "Close a browser tab.", {
        type: "object",
        properties: { tabId: { type: "string" } },
        required: ["tabId"],
        additionalProperties: false,
      }),
    ],
  },
] as const;

function functionTool(name: string, description: string, inputSchema: Record<string, unknown>) {
  return { type: "function" as const, name, description, inputSchema };
}

function emptySchema() {
  return { type: "object", properties: {}, additionalProperties: false };
}
