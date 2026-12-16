import { randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";
import { DIRECT_REDIRECT_URL } from "../../../shared/connections";
import { type FakeMcpOptions, type FakeMcpServer, startFakeMcpServer } from "./fake-mcp-server";

/**
 * Sample MCP servers for exercising Bastion's direct connections by hand (`bun run sample:mcp`):
 * one per way of connecting, on fixed ports, with values generated at each start. In-memory only.
 */
export interface SampleServer {
  port: number;
  /** The address to type in Bastion. */
  url: string;
  title: string;
  /** What to choose in Bastion, in a few words. */
  choose: string;
  headers: Record<string, string>;
  client: { clientId: string; clientSecret: string | null } | null;
  /** The provider (issuer) to type, when the server names none. */
  issuer: string | null;
  scopes: string[];
  fake: FakeMcpServer;
}

export interface SampleServers {
  servers: SampleServer[];
  /** This computer's local network addresses (--lan), to type from Bastion for the http refusal. */
  lanAddresses: string[];
  close: () => Promise<void>;
}

/** The fixed ports of the sample set; ephemeral ports (0) are for tests. */
export const SAMPLE_PORTS = {
  open: 7401,
  headers: 7402,
  ownClient: 7403,
  noPrm: 7404,
  noPrmIssuer: 7405,
  gatedLogin: 7406,
} as const;

const SCOPES = ["documents:read", "profile"];

const DOCUMENTS = {
  welcome: "Synthetic document: welcome to the sample service. Nothing here is real.",
  "quarterly-notes":
    "Synthetic document: the sample team shipped three things this quarter (all invented).",
};

function random(prefix: string): string {
  return `${prefix}-${randomBytes(9).toString("base64url")}`;
}

/**
 * Starts the sample set. `ephemeral` picks free ports (tests); `lan` listens on every address so
 * another computer (or this one by its network address) can reach them over plain http.
 */
export async function startSampleServers(
  options: { ephemeral?: boolean; lan?: boolean; redirectUrl?: string; autoApprove?: boolean } = {},
): Promise<SampleServers> {
  const redirectUrl = options.redirectUrl ?? DIRECT_REDIRECT_URL;
  const started: FakeMcpServer[] = [];
  const port = (fixed: number) => (options.ephemeral ? 0 : fixed);
  const common: Partial<FakeMcpOptions> = {
    host: options.lan ? "0.0.0.0" : "127.0.0.1",
    originFromHost: true,
    // --auto-approve skips the consent page (an unattended run); the redirect URL is still checked.
    interactive: !options.autoApprove,
    documents: DOCUMENTS,
  };
  const start = async (config: FakeMcpOptions): Promise<FakeMcpServer> => {
    const server = await startFakeMcpServer({ ...common, ...config });
    // A short-lived token, so renewal is exercised too.
    server.oauth.expiresIn = 600;
    started.push(server);
    return server;
  };
  const close = async () => {
    for (const server of started.splice(0)) await server.close().catch(() => undefined);
  };
  try {
    const servers: SampleServer[] = [];

    const open = await start({ mode: "open", name: "sample-open", port: port(SAMPLE_PORTS.open) });
    servers.push({
      ...describe(open, "Open server"),
      choose: "Nothing: it answers without credentials (Confirm).",
      headers: {},
      client: null,
      issuer: null,
      scopes: [],
    });

    const headers = { "X-Proxy-Client": random("client"), "X-Proxy-Token": random("token") };
    const proxied = await start({
      mode: "headers",
      name: "sample-two-headers",
      requiredHeaders: headers,
      port: port(SAMPLE_PORTS.headers),
    });
    servers.push({
      ...describe(proxied, "Behind two headers (an access proxy)"),
      choose: "Headers: add both names and values.",
      headers,
      client: null,
      issuer: null,
      scopes: [],
    });

    const ownClient = { client_id: random("sample-app"), client_secret: random("secret") };
    const signIn = await start({
      mode: "oauth-preregistered",
      name: "sample-own-client",
      clients: [{ ...ownClient, redirect_uris: [redirectUrl] }],
      allowedScopes: SCOPES,
      scopesSupported: SCOPES,
      port: port(SAMPLE_PORTS.ownClient),
    });
    servers.push({
      ...describe(signIn, "Sign-in with your own app (no auto-registration)"),
      choose: "Sign in: Client ID and client secret; optionally pin scopes.",
      headers: {},
      client: { clientId: ownClient.client_id, clientSecret: ownClient.client_secret },
      issuer: null,
      scopes: SCOPES,
    });

    const publicClient = { client_id: random("sample-public-app") };
    const noPrm = await start({
      mode: "oauth-preregistered",
      name: "sample-typed-provider",
      noPrm: true,
      clients: [{ ...publicClient, redirect_uris: [redirectUrl] }],
      allowedScopes: SCOPES,
      port: port(SAMPLE_PORTS.noPrm),
      asPort: port(SAMPLE_PORTS.noPrmIssuer),
    });
    servers.push({
      ...describe(noPrm, "Sign-in whose provider you type (the server names none)"),
      choose: "Sign in: Client ID (public, no secret) and the provider address below.",
      headers: {},
      client: { clientId: publicClient.client_id, clientSecret: null },
      issuer: noPrm.asOrigin,
      scopes: SCOPES,
    });

    const gate = { "X-Proxy-Token": random("gate") };
    const gatedClient = { client_id: random("sample-gated-app"), client_secret: random("secret") };
    const gated = await start({
      mode: "oauth-preregistered",
      name: "sample-header-and-sign-in",
      gate,
      clients: [{ ...gatedClient, redirect_uris: [redirectUrl] }],
      allowedScopes: SCOPES,
      scopesSupported: SCOPES,
      port: port(SAMPLE_PORTS.gatedLogin),
    });
    servers.push({
      ...describe(gated, "A header in front of a sign-in"),
      choose: "Sign in: add the header, then Client ID and client secret.",
      headers: gate,
      client: { clientId: gatedClient.client_id, clientSecret: gatedClient.client_secret },
      issuer: null,
      scopes: SCOPES,
    });

    return { servers, lanAddresses: options.lan ? lanAddresses() : [], close };
  } catch (error) {
    await close();
    throw error;
  }
}

function describe(
  fake: FakeMcpServer,
  title: string,
): Pick<SampleServer, "port" | "url" | "title" | "fake"> {
  return { port: Number(new URL(fake.origin).port), url: fake.url, title, fake };
}

/** This computer's IPv4 addresses on its local networks (not loopback). */
export function lanAddresses(): string[] {
  const found: string[] = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) found.push(entry.address);
    }
  }
  return found;
}

/** The table the script prints: what to type and choose in Bastion for each server. */
export function sampleTable(set: SampleServers, redirectUrl = DIRECT_REDIRECT_URL): string {
  const lines: string[] = [];
  for (const server of set.servers) {
    lines.push(`${server.title}`);
    lines.push(`  Address:        ${server.url}`);
    lines.push(`  In Bastion:     ${server.choose}`);
    for (const [name, value] of Object.entries(server.headers)) {
      lines.push(`  Header:         ${name}: ${value}`);
    }
    if (server.client) {
      lines.push(`  Client ID:      ${server.client.clientId}`);
      lines.push(`  Client secret:  ${server.client.clientSecret ?? "(none: public client)"}`);
      lines.push(`  Redirect URL:   ${redirectUrl} (registered at the sample service)`);
    }
    if (server.issuer) lines.push(`  Provider:       ${server.issuer}`);
    if (server.scopes.length) lines.push(`  Scopes offered: ${server.scopes.join(" ")}`);
    lines.push("");
  }
  if (set.lanAddresses.length) {
    lines.push("Over the local network (plain http, refused for anything but the open server):");
    for (const address of set.lanAddresses) {
      for (const server of set.servers) {
        if (server.port === SAMPLE_PORTS.noPrmIssuer) continue;
        lines.push(`  ${server.url.replace("127.0.0.1", address)}   (${server.title})`);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}
