/**
 * The catalog of known MCP services: data only, read by the renderer to list and explain them and
 * by the backend to resolve an entry by id. Every server is maintained by the service itself or
 * by the MCP project. A catalog entry is a shortcut onto the same direct add flow: the probe stays
 * the source of truth for whether the server answers.
 */

/** What a service asks of the person before connecting, shown before they start. */
export type CatalogRequirement =
  | "login"
  | "own-app"
  | "key"
  | "admin"
  | "work-account"
  | "paid-plan"
  | "own-instance"
  | "hosted-page";

export type CatalogGroup = "work" | "personal";

/**
 * How a catalog server connects: auto (the probe decides, as for a pasted address), headers (an
 * access key in the named headers), login-own-client (a browser sign-in with an app the person
 * created on the service) or login-metadata (a sign-in with Bastion's public client record).
 */
export type CatalogForm = "auto" | "headers" | "login-own-client" | "login-metadata";

/** A server address built from the person's answer (never a secret). */
export type CatalogTargetTemplate =
  /** The https address of the person's own instance; path is appended to it. */
  | { ask: "https-base"; path: string; label: string; placeholder: string }
  /** A local command; the folder the person names is its last argument. */
  | { ask: "folder"; command: string; args: string[]; label: string; placeholder: string };

export interface CatalogServer {
  id: string;
  name: string;
  /** The server's https address, or how to build it from the person's answer. */
  target: string | CatalogTargetTemplate;
  /** The read-only address, preferred when the service offers one. */
  readOnlyTarget?: string;
  form: CatalogForm;
  /** Header names the key goes in (form headers). */
  headerNames?: string[];
  /** The sign-in provider (issuer) Bastion signs in with (login-own-client). */
  authorizationServer?: string;
  /** Scopes Bastion asks for, separated by spaces: read-only ones. */
  scopes?: string;
  /** Extra parameters of the authorization request, only when the service needs them. */
  authorizationParams?: { access_type?: "offline"; prompt?: "consent" };
  /** APIs to enable at the service for this server (own app). */
  enableApis?: string[];
  /** Whether the server starts checked when the entry opens. */
  defaultSelected: boolean;
  /** Why connecting this server is risky; the person accepts it before saving. */
  risk?: string;
  /** A short note shown next to the server (for example: not yet tested live). */
  note?: string;
}

export interface CatalogOwnApp {
  /** The service's console, where the person creates the app. */
  consoleUrl: string;
  steps: string[];
  /** Which redirect URL the person registers: this computer's, or Bastion's public page. */
  redirect: "loopback" | "hosted";
  /** Whether the service gives the app a client secret the person copies too. */
  secretRequired: boolean;
}

export interface CatalogSource {
  url: string;
  /** When Bastion's team last checked it (YYYY-MM-DD). */
  checkedOn: string;
}

export interface CatalogEntry {
  id: string;
  name: string;
  /** Other names the person may search for (products, local names). */
  aliases: string[];
  groups: CatalogGroup[];
  maintainer: "service" | "mcp-project";
  /** available: connects; closed: only clients the service approved; checking: not yet confirmed. */
  status: "available" | "closed" | "checking";
  /** Why the entry does not connect from Bastion (closed or checking). */
  closedReason?: string;
  /** How the person can still use it: through an origin that is allowed to connect. */
  originPath?: string;
  requirements: CatalogRequirement[];
  /** What to ask the company admin, when the service depends on them. */
  adminAsk?: string;
  /** How long a sign-in lasts, when the service limits it. */
  loginValidity?: string;
  /** The guide to create the person's own app (login-own-client). */
  ownApp?: CatalogOwnApp;
  /** Servers of one service that share the person's app. */
  clientGroup?: string;
  /** A short note shown in the entry's details. */
  note?: string;
  servers: CatalogServer[];
  sources: CatalogSource[];
}

export const CATALOG_CHECKED_ON = "2026-12-19";

/** What each requirement looks like as a badge. */
export const REQUIREMENT_LABELS: Record<CatalogRequirement, string> = {
  login: "Sign-in only",
  "own-app": "Your own app",
  key: "Access key",
  admin: "Admin approval",
  "work-account": "Work account",
  "paid-plan": "Paid plan",
  "own-instance": "Your own instance",
  "hosted-page": "Bastion's public page",
};

const GOOGLE_SCOPE = "https://www.googleapis.com/auth/";
const GOOGLE_AS = "https://accounts.google.com";
const GOOGLE_PARAMS = { access_type: "offline", prompt: "consent" } as const;

function googleServer(
  id: string,
  name: string,
  host: string,
  scopes: string[],
  apis: string[],
  defaultSelected: boolean,
  note?: string,
): CatalogServer {
  return {
    id,
    name,
    target: `https://${host}/mcp/v1`,
    form: "login-own-client",
    authorizationServer: GOOGLE_AS,
    scopes: scopes.map((scope) => `${GOOGLE_SCOPE}${scope}`).join(" "),
    authorizationParams: { ...GOOGLE_PARAMS },
    enableApis: [host, ...apis],
    defaultSelected,
    ...(note ? { note } : {}),
  };
}

const source = (url: string): CatalogSource => ({ url, checkedOn: CATALOG_CHECKED_ON });

/** Google servers Bastion's team has not yet connected live: off by default, and said so. */
const GOOGLE_NOT_TESTED = "Not yet tested with Bastion.";

/** The first batch of the catalog. */
export const SERVICE_CATALOG: readonly CatalogEntry[] = [
  {
    id: "google",
    name: "Google",
    aliases: [
      "Gmail",
      "Google Drive",
      "Google Calendar",
      "Agenda",
      "Google Docs",
      "Google Sheets",
      "Planilhas",
      "Google Slides",
      "Google Tasks",
      "Google Chat",
      "Google Workspace",
    ],
    groups: ["work", "personal"],
    maintainer: "service",
    status: "available",
    requirements: ["own-app"],
    loginValidity:
      "While your app's audience is in Testing, Google ends the sign-in after 7 days. An Internal app (Google Workspace) or a published app keeps it.",
    clientGroup: "google",
    ownApp: {
      consoleUrl: "https://console.cloud.google.com/auth/clients",
      steps: [
        "In the Google Cloud console, create a project (or pick one of yours).",
        "In APIs & Services > Library, enable the APIs listed below for the servers you chose: each MCP API and its product API.",
        "In Google Auth Platform > Audience: with a Google Workspace account choose Internal; otherwise choose External and add your own account as a test user.",
        "In Google Auth Platform > Clients, create an OAuth client of type Desktop app (or Web application with the redirect URL below).",
        'If the form shows "Use this client for an AI-powered agent", tick it.',
        "Copy the Client ID and the Client secret into Bastion's secure fields on the next step.",
      ],
      redirect: "loopback",
      secretRequired: true,
    },
    servers: [
      googleServer(
        "gmail",
        "Gmail",
        "gmailmcp.googleapis.com",
        ["gmail.readonly"],
        ["gmail.googleapis.com"],
        true,
      ),
      googleServer(
        "drive",
        "Google Drive",
        "drivemcp.googleapis.com",
        ["drive.readonly"],
        ["drive.googleapis.com"],
        true,
      ),
      googleServer(
        "calendar",
        "Google Calendar",
        "calendarmcp.googleapis.com",
        ["calendar.calendarlist.readonly", "calendar.events.readonly"],
        ["calendar-json.googleapis.com"],
        true,
      ),
      googleServer(
        "docs",
        "Google Docs",
        "docsmcp.googleapis.com",
        ["documents.readonly"],
        ["docs.googleapis.com"],
        false,
        GOOGLE_NOT_TESTED,
      ),
      googleServer(
        "sheets",
        "Google Sheets",
        "sheetsmcp.googleapis.com",
        ["spreadsheets.readonly"],
        ["sheets.googleapis.com"],
        false,
        GOOGLE_NOT_TESTED,
      ),
      googleServer(
        "slides",
        "Google Slides",
        "slidesmcp.googleapis.com",
        ["presentations.readonly"],
        ["slides.googleapis.com"],
        false,
        GOOGLE_NOT_TESTED,
      ),
      googleServer(
        "tasks",
        "Google Tasks",
        "tasksmcp.googleapis.com",
        ["tasks.readonly"],
        ["tasks.googleapis.com"],
        false,
        GOOGLE_NOT_TESTED,
      ),
      googleServer(
        "chat",
        "Google Chat",
        "chatmcp.googleapis.com",
        ["chat.spaces.readonly", "chat.messages.readonly"],
        ["chat.googleapis.com"],
        false,
        `${GOOGLE_NOT_TESTED} Reading works as is; sending messages also needs a Chat app configured in the Google Cloud console.`,
      ),
    ],
    sources: [
      source("https://developers.google.com/workspace/guides/configure-mcp-servers"),
      source("https://console.cloud.google.com/auth/clients"),
    ],
  },
  {
    id: "slack",
    name: "Slack",
    aliases: [],
    groups: ["work"],
    maintainer: "service",
    status: "available",
    requirements: ["own-app", "admin"],
    adminAsk:
      "Ask your Slack admin to approve installing the internal app you created in the workspace, with the Slack MCP server turned on for it.",
    clientGroup: "slack",
    ownApp: {
      consoleUrl: "https://api.slack.com/apps",
      steps: [
        "At api.slack.com/apps, create a new app from scratch in your workspace.",
        "In OAuth & Permissions, add the redirect URL below.",
        "In OAuth & Permissions > User Token Scopes, add the read scopes listed below.",
        'In Agents, turn on "Slack Model Context Protocol (MCP) Server".',
        "Install the app in the workspace (your admin may have to approve it).",
        "In Basic Information, copy the Client ID and the Client Secret into Bastion's secure fields on the next step.",
      ],
      redirect: "loopback",
      secretRequired: true,
    },
    servers: [
      {
        id: "slack",
        name: "Slack",
        target: "https://mcp.slack.com/mcp",
        form: "login-own-client",
        // The provider comes from the server's own sign-in metadata (on mcp.slack.com).
        scopes: [
          "search:read.public",
          "search:read.private",
          "search:read.im",
          "search:read.mpim",
          "channels:history",
          "groups:history",
          "im:history",
          "mpim:history",
          "channels:read",
          "groups:read",
          "im:read",
          "mpim:read",
          "users:read",
        ].join(" "),
        defaultSelected: true,
      },
    ],
    sources: [
      source("https://docs.slack.dev/ai/slack-mcp-server"),
      source("https://docs.slack.dev/ai/slack-mcp-server/connect-to-harnesses"),
    ],
  },
  {
    id: "notion",
    name: "Notion",
    aliases: [],
    groups: ["work", "personal"],
    maintainer: "service",
    status: "available",
    requirements: ["login"],
    loginValidity: "Notion ends the sign-in after 180 days, or after 30 days without use.",
    servers: [
      {
        id: "notion",
        name: "Notion",
        target: "https://mcp.notion.com/mcp",
        form: "auto",
        defaultSelected: true,
      },
    ],
    sources: [source("https://developers.notion.com/guides/mcp/build-mcp-client")],
  },
  {
    id: "linear",
    name: "Linear",
    aliases: [],
    groups: ["work"],
    maintainer: "service",
    status: "available",
    requirements: ["login"],
    note: "Bastion connects Linear's read-only address, which only ever exposes read tools. Linear also accepts an API key (Authorization: Bearer) instead of the sign-in.",
    servers: [
      {
        id: "linear",
        name: "Linear",
        target: "https://mcp.linear.app/mcp",
        readOnlyTarget: "https://mcp.linear.app/mcp/readonly",
        form: "auto",
        defaultSelected: true,
      },
    ],
    sources: [source("https://linear.app/docs/mcp")],
  },
  {
    id: "github",
    name: "GitHub",
    aliases: [],
    groups: ["work", "personal"],
    maintainer: "service",
    status: "available",
    requirements: ["key"],
    adminAsk:
      "In an organization, ask your GitHub admin to allow the MCP servers policy for Copilot, if it is turned off.",
    note: "Create a personal access token on GitHub with only the permissions you want agents to have, and enter it in the secure field.",
    servers: [
      {
        id: "github",
        name: "GitHub",
        target: "https://api.githubcopilot.com/mcp/",
        readOnlyTarget: "https://api.githubcopilot.com/mcp/readonly",
        form: "headers",
        headerNames: ["Authorization"],
        defaultSelected: true,
      },
    ],
    sources: [
      source(
        "https://docs.github.com/en/copilot/how-tos/provide-context/use-mcp-in-your-ide/set-up-the-github-mcp-server",
      ),
      source("https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md"),
    ],
  },
  {
    id: "atlassian",
    name: "Atlassian",
    aliases: ["Jira", "Confluence", "Rovo"],
    groups: ["work"],
    maintainer: "service",
    status: "available",
    requirements: ["login"],
    adminAsk:
      "If the sign-in is blocked, ask your Atlassian admin to allow Bastion in the Rovo MCP server settings (Atlassian Administration).",
    note: "Signs in through the browser (OAuth 2.1). An API token works instead only if your organization's admin turned it on (Authorization: Basic with your email and token, or Bearer with an API key).",
    servers: [
      {
        id: "atlassian",
        name: "Atlassian (Jira and Confluence)",
        target: "https://mcp.atlassian.com/v2/mcp",
        form: "auto",
        defaultSelected: true,
      },
    ],
    sources: [
      source("https://github.com/atlassian/atlassian-mcp-server"),
      source(
        "https://developer.atlassian.com/cloud/rovo-mcp/guides/authentication-and-authorization/",
      ),
    ],
  },
  {
    id: "stripe",
    name: "Stripe",
    aliases: [],
    groups: ["work"],
    maintainer: "service",
    status: "available",
    requirements: ["login"],
    loginValidity: "Stripe ends the sign-in after 14 days.",
    servers: [
      {
        id: "stripe",
        name: "Stripe",
        target: "https://mcp.stripe.com",
        form: "auto",
        defaultSelected: false,
        risk: "Moves money: its tools can create refunds, payouts and transfers.",
      },
    ],
    sources: [source("https://docs.stripe.com/mcp")],
  },
  {
    id: "zapier",
    name: "Zapier",
    aliases: [],
    groups: ["work", "personal"],
    maintainer: "service",
    status: "available",
    requirements: ["key"],
    note: "Create an MCP server in Zapier, choose its actions there, and generate its token; enter the token in the secure field.",
    servers: [
      {
        id: "zapier",
        name: "Zapier",
        target: "https://mcp.zapier.com/api/v1/connect",
        form: "headers",
        headerNames: ["Authorization"],
        defaultSelected: true,
      },
    ],
    sources: [source("https://docs.zapier.com/mcp/get-started/authentication")],
  },
  {
    id: "home-assistant",
    name: "Home Assistant",
    aliases: ["Casa", "Home"],
    groups: ["personal"],
    maintainer: "service",
    status: "available",
    requirements: ["own-instance", "hosted-page"],
    note: 'In Home Assistant, add the Model Context Protocol Server integration and turn on its read-only option. The address must be https, such as your Nabu Casa remote URL or your own https address, and match the URL Home Assistant has in Settings > System > Network; http://homeassistant.local:8123 is refused. Turning on "control" later lets agents change your home.',
    servers: [
      {
        id: "home-assistant",
        name: "Home Assistant",
        target: {
          ask: "https-base",
          path: "/api/mcp",
          label: "Your Home Assistant https address",
          placeholder: "https://example.ui.nabu.casa",
        },
        form: "login-metadata",
        defaultSelected: true,
      },
    ],
    sources: [source("https://www.home-assistant.io/integrations/mcp_server/")],
  },
  {
    id: "local-files",
    name: "Local files",
    aliases: ["Files", "Filesystem", "Arquivos", "Pasta", "Folder"],
    groups: ["work", "personal"],
    maintainer: "mcp-project",
    status: "available",
    requirements: [],
    note: "Runs the MCP project's file server on this computer, limited to the folder you choose.",
    servers: [
      {
        id: "local-files",
        name: "Local files",
        target: {
          ask: "folder",
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-filesystem@2.5.0"],
          label: "Folder agents may read",
          placeholder: "/Users/you/Documents",
        },
        form: "auto",
        defaultSelected: true,
      },
    ],
    sources: [
      source("https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem"),
      source("https://www.npmjs.com/package/@modelcontextprotocol/server-filesystem"),
    ],
  },
  {
    id: "figma",
    name: "Figma",
    aliases: [],
    groups: ["work"],
    maintainer: "service",
    status: "closed",
    closedReason:
      "Figma's MCP server only accepts clients Figma approved, through a waitlist with no date. Bastion is not one of them, so it cannot connect directly.",
    originPath:
      "Connect Figma in Codex (an approved client), then link it here from Codex under Connections.",
    requirements: [],
    servers: [],
    sources: [
      source("https://developers.figma.com/docs/figma-mcp-server/remote-server-installation"),
    ],
  },
  {
    id: "microsoft-365",
    name: "Microsoft 365",
    aliases: ["Outlook", "Teams", "SharePoint", "OneDrive", "Microsoft"],
    groups: ["work"],
    maintainer: "service",
    status: "checking",
    closedReason:
      "Bastion is still checking Microsoft's official documentation for what its MCP server requires (a work account, an app registered in Entra and the admin's consent).",
    originPath:
      "Until then, connect it in a program that already supports it and link it from that origin.",
    requirements: ["work-account", "own-app", "admin"],
    servers: [],
    sources: [source("https://learn.microsoft.com/en-us/entra/identity-platform/")],
  },
];

/** Whether an entry can be connected from Bastion. */
export function isConnectable(entry: CatalogEntry): boolean {
  return entry.status === "available" && entry.servers.length > 0;
}

/** Text as search compares it: no accents, lower case. */
export function foldText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/** Entries whose name, aliases or servers match the query (all of them for an empty one). */
export function searchCatalog(
  query: string,
  catalog: readonly CatalogEntry[] = SERVICE_CATALOG,
): CatalogEntry[] {
  const folded = foldText(typeof query === "string" ? query : "");
  if (!folded) return [...catalog];
  return catalog.filter((entry) =>
    [entry.name, ...entry.aliases, ...entry.servers.map((server) => server.name)].some((name) =>
      foldText(name).includes(folded),
    ),
  );
}

/** An entry and one of its servers by id; null when either is unknown. */
export function findCatalogServer(
  entryId: string,
  serverId: string,
  catalog: readonly CatalogEntry[] = SERVICE_CATALOG,
): { entry: CatalogEntry; server: CatalogServer } | null {
  const entry = catalog.find((candidate) => candidate.id === entryId);
  const server = entry?.servers.find((candidate) => candidate.id === serverId);
  return entry && server ? { entry, server } : null;
}

/** An address as compared with the catalog's: lower-case origin, path without trailing slashes. */
function comparableUrl(text: string): string | null {
  try {
    const url = new URL(text.trim());
    if (url.username || url.password || url.hash) return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}${url.search}`;
  } catch {
    return null;
  }
}

/**
 * The connectable entry and server whose fixed address (or read-only address) is this one; null
 * when none. A pasted, proposed or saved address of a known server connects as the catalog says.
 */
export function findCatalogServerByUrl(
  url: string,
  catalog: readonly CatalogEntry[] = SERVICE_CATALOG,
): { entry: CatalogEntry; server: CatalogServer } | null {
  const wanted = typeof url === "string" ? comparableUrl(url) : null;
  if (!wanted) return null;
  for (const entry of catalog) {
    if (!isConnectable(entry)) continue;
    for (const server of entry.servers) {
      const targets = [
        typeof server.target === "string" ? server.target : null,
        server.readOnlyTarget ?? null,
      ];
      if (targets.some((target) => target !== null && comparableUrl(target) === wanted)) {
        return { entry, server };
      }
    }
  }
  return null;
}

/** The answer a catalog server needs, or null when it needs none. */
export function catalogQuestion(server: CatalogServer): CatalogTargetTemplate | null {
  return typeof server.target === "string" ? null : server.target;
}

/** Raised when the person's answer cannot build the server's address; the message is for them. */
export class CatalogTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogTargetError";
  }
}

export type CatalogTarget =
  | { kind: "http"; url: string }
  | { kind: "command"; command: string; args: string[] };

// biome-ignore lint/suspicious/noControlCharactersInRegex: an answer cannot hold control characters.
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * The address or command a catalog server connects to: its read-only address when it has one, or
 * the template filled with the person's answer (checked: an https base without credentials,
 * query or fragment; an absolute folder path).
 */
export function resolveCatalogTarget(
  entry: CatalogEntry,
  server: CatalogServer,
  answer?: string | null,
): CatalogTarget {
  if (!isConnectable(entry)) throw new CatalogTargetError(`${entry.name} cannot connect here.`);
  if (typeof server.target === "string") {
    return { kind: "http", url: server.readOnlyTarget ?? server.target };
  }
  const text = typeof answer === "string" ? answer.trim() : "";
  const template = server.target;
  if (!text) throw new CatalogTargetError(`Enter ${template.label.toLowerCase()}.`);
  if (text.length > 1_000 || CONTROL.test(text)) {
    throw new CatalogTargetError(`Check ${template.label.toLowerCase()}: it cannot be used.`);
  }
  if (template.ask === "https-base") {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      throw new CatalogTargetError("Enter the full address, starting with https://.");
    }
    if (url.protocol !== "https:") {
      throw new CatalogTargetError("Enter an https:// address: the sign-in needs encryption.");
    }
    if (url.username || url.password || url.search || url.hash) {
      throw new CatalogTargetError(
        "Enter only the address, without a user name, password or anything after ? or #.",
      );
    }
    const base = url.pathname.replace(/\/+$/, "");
    const path = base.endsWith(template.path) ? base : `${base}${template.path}`;
    return { kind: "http", url: `${url.origin}${path}` };
  }
  // A folder: an absolute path, passed as one argument (never through a shell).
  if (!/^(?:\/|[A-Za-z]:[\\/])/.test(text)) {
    throw new CatalogTargetError("Enter the folder's full path, such as /Users/you/Documents.");
  }
  if (/[$`]/.test(text)) {
    throw new CatalogTargetError("The folder's path cannot contain $ or `.");
  }
  return { kind: "command", command: template.command, args: [...template.args, text] };
}
