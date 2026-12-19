// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BASTION_CLIENT_METADATA_URL,
  BASTION_HOSTED_CALLBACK_URL,
  directRedirectUrl,
} from "../../shared/connections";
import type { DirectAddSnapshot } from "../../shared/ipc";
import { type CatalogEntry, SERVICE_CATALOG } from "../../shared/service-catalog";
import type { SecretVault } from "../secret-vault";
import type { CodexOriginBridge } from "./codex-origin";
import { ConnectionStore } from "./connection-store";
import { CATALOG_ANSWER_REFUSED, CATALOG_UNKNOWN, ConnectionsService } from "./connections-service";
import { DirectClientPool } from "./direct-client";
import {
  CATALOG_KEY_EXPLANATION,
  HOSTED_LOGIN_EXPLANATION,
  HOSTED_UNAVAILABLE,
  ownAppExplanation,
  ownAppReusedExplanation,
  RISK_NOT_ACCEPTED,
  SAVED_LOGIN_KEPT,
} from "./direct-flow";
import { DirectSecretStore } from "./direct-secrets";
import { saveRenewedSecret } from "./direct-wiring";
import {
  approvingBrowser,
  type FakeMcpOptions,
  type FakeMcpServer,
  hostedPageBrowser,
  startFakeMcpServer,
} from "./testing/fake-mcp-server";
import { testRedirectPort } from "./testing/redirect-port";

const CLIENT_SECRET = "client-secret-SYNTH-catalog-77";

let root: string;
const servers: FakeMcpServer[] = [];
const services: ConnectionsService[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bastion-catalog-"));
});

afterEach(async () => {
  for (const service of services.splice(0)) await service.stopDirect();
  for (const server of servers.splice(0)) await server.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function fakeServer(options: FakeMcpOptions): Promise<FakeMcpServer> {
  const server = await startFakeMcpServer(options);
  servers.push(server);
  return server;
}

function fakeVault(): SecretVault {
  return {
    kind: () => "os",
    encrypt: (plain) => Buffer.from([...plain].reverse().join("")).toString("base64"),
    decrypt: (cipher) => [...Buffer.from(cipher, "base64").toString()].reverse().join(""),
  };
}

interface Harness {
  service: ConnectionsService;
  secrets: DirectSecretStore;
  flows: Array<DirectAddSnapshot | null>;
  redirectPort: number;
  /** Each sign-in page the browser opened. */
  opened: string[];
}

/** A service whose catalog holds the test entries and the real closed and checked ones. */
async function createService(
  catalog: CatalogEntry[],
  options: {
    /** Whether Bastion's public client record is online (default: not, and nothing fetched). */
    hostedClient?: () => Promise<boolean>;
    /** The browser plays Bastion's hosted callback page. */
    hostedBrowser?: boolean;
  } = {},
): Promise<Harness> {
  catalog.push(...SERVICE_CATALOG.filter((entry) => entry.status !== "available"));
  const flows: Array<DirectAddSnapshot | null> = [];
  const redirectPort = await testRedirectPort();
  const opened: string[] = [];
  const bridge = {
    reset: () => undefined,
    listServers: async () => [],
    takeElicitation: () => false,
    callTool: async () => ({ content: [] }),
  } as unknown as CodexOriginBridge;
  const secrets = new DirectSecretStore(root, fakeVault(), false);
  const pool = new DirectClientPool({
    secretFor: (id) => secrets.get(id),
    requestTimeoutMs: 5_000,
    saveSecret: (id, secret, previous) => saveRenewedSecret(secrets, id, secret, previous),
  });
  const service = new ConnectionsService(new ConnectionStore(root), bridge, () => undefined, {
    pool,
    secrets,
    openExternal: options.hostedBrowser
      ? hostedPageBrowser(redirectPort, opened)
      : approvingBrowser(opened),
    loginOptions: { timeoutMs: 10_000, redirectPort },
    hostedClient: options.hostedClient ?? (async () => false),
    onFlowChanged: (flow) => flows.push(flow),
    // The same array: a test may add an entry once its server runs.
    catalog,
  });
  await service.initialize();
  services.push(service);
  return { service, secrets, flows, redirectPort, opened };
}

function entry(
  id: string,
  servers: CatalogEntry["servers"],
  extra: Partial<CatalogEntry> = {},
): CatalogEntry {
  return {
    id,
    name: `Synthetic ${id}`,
    aliases: [],
    groups: ["work"],
    maintainer: "service",
    status: "available",
    requirements: ["login"],
    servers,
    sources: [{ url: "https://example.test/docs", checkedOn: "2026-12-19" }],
    ...extra,
  };
}

describe("catalog start", () => {
  it("connects an auto entry through the normal sign-in, named as the catalog names it", async () => {
    const server = await fakeServer({ mode: "oauth" });
    const harness = await createService([
      entry("notes", [
        {
          id: "notes",
          name: "Synthetic Notes",
          target: server.url,
          form: "auto",
          defaultSelected: true,
        },
      ]),
    ]);
    const started = await harness.service.startCatalogConnection("notes", "notes");
    expect(started).toMatchObject({
      stage: "needs-login",
      target: server.url,
      catalog: { entryId: "notes", serverId: "notes" },
    });
    const listed = await harness.service.direct.login(started.flowId);
    expect(listed.stage).toBe("preview");
    expect(listed.preview?.items[0]).toMatchObject({
      name: "Synthetic Notes",
      defaultSelected: true,
    });
    expect(listed.preview?.items[0]?.risk).toBeUndefined();
    const saved = await harness.service.direct.confirm(started.flowId);
    expect(saved.connection).toMatchObject({
      name: "Synthetic Notes",
      reference: { kind: "direct", url: server.url, auth: "oauth" },
    });
  });

  it("opens the headers form with the catalog's header for a key server", async () => {
    const server = await fakeServer({ mode: "key" });
    const harness = await createService([
      entry("keyed", [
        {
          id: "keyed",
          name: "Synthetic Keyed",
          target: server.url,
          form: "headers",
          headerNames: ["Authorization"],
          defaultSelected: true,
        },
      ]),
    ]);
    const started = await harness.service.startCatalogConnection("keyed", "keyed");
    expect(started).toMatchObject({
      stage: "choose-method",
      explanation: CATALOG_KEY_EXPLANATION,
      canUseKey: true,
      config: { form: "headers", headers: [{ name: "Authorization", hasValue: false }] },
    });
    const listed = await harness.service.direct.configure(started.flowId, {
      form: "headers",
      headers: [{ name: "Authorization", value: server.key }],
    });
    expect(listed.stage).toBe("preview");
    const saved = await harness.service.direct.confirm(started.flowId);
    expect(saved.connection?.reference).toMatchObject({
      auth: "headers",
      headers: ["Authorization"],
    });
    expect(saved.connection?.name).toBe("Synthetic Keyed");
  });

  it("uses the read-only address when the service offers one", async () => {
    const server = await fakeServer({ mode: "open", path: "/mcp/readonly" });
    const harness = await createService([
      entry("ro", [
        {
          id: "ro",
          name: "Synthetic Read-only",
          target: `${server.origin}/mcp`,
          readOnlyTarget: server.url,
          form: "auto",
          defaultSelected: true,
        },
      ]),
    ]);
    const started = await harness.service.startCatalogConnection("ro", "ro");
    expect(started).toMatchObject({
      stage: "confirm-open",
      target: `${server.origin}/mcp/readonly`,
    });
    expect(server.requests.every((request) => request.path === "/mcp/readonly")).toBe(true);
  });

  it("does not save a risky server until the person accepts its risk", async () => {
    const server = await fakeServer({ mode: "open" });
    const harness = await createService([
      entry("money", [
        {
          id: "money",
          name: "Synthetic Payments",
          target: server.url,
          form: "auto",
          defaultSelected: false,
          risk: "Moves money.",
        },
      ]),
    ]);
    const started = await harness.service.startCatalogConnection("money", "money");
    const listed = await harness.service.direct.confirm(started.flowId);
    expect(listed.flow?.preview?.items[0]).toMatchObject({
      risk: "Moves money.",
      defaultSelected: false,
    });
    const refused = await harness.service.direct.confirm(started.flowId);
    expect(refused).toMatchObject({
      connection: null,
      flow: { stage: "preview", error: RISK_NOT_ACCEPTED },
    });
    expect(harness.service.list()).toEqual([]);
    const saved = await harness.service.direct.confirm(started.flowId, { acceptRisk: true });
    expect(saved.connection?.name).toBe("Synthetic Payments");
  });

  it("refuses unknown, closed and still-checked services before contacting anything", async () => {
    const harness = await createService([]);
    await expect(harness.service.startCatalogConnection("nothing", "x")).rejects.toThrow(
      CATALOG_UNKNOWN,
    );
    await expect(harness.service.startCatalogConnection("figma", "figma")).rejects.toThrow(
      /approved/,
    );
    await expect(
      harness.service.startCatalogConnection("microsoft-365", "microsoft-365"),
    ).rejects.toThrow(/checking/);
    expect(harness.flows).toEqual([]);
  });

  it("refuses an answer that carries a credential", async () => {
    const harness = await createService([
      entry("home", [
        {
          id: "home",
          name: "Synthetic Home",
          target: { ask: "https-base", path: "/api/mcp", label: "Address", placeholder: "" },
          form: "auto",
          defaultSelected: true,
        },
      ]),
    ]);
    for (const answer of [
      "https://user:pw-SYNTH@home.example.test",
      "https://home.example.test/?token=abc-SYNTH",
      "Bearer abc-SYNTH-123",
    ]) {
      await expect(harness.service.startCatalogConnection("home", "home", answer)).rejects.toThrow(
        CATALOG_ANSWER_REFUSED,
      );
    }
    await expect(
      harness.service.startCatalogConnection("home", "home", "http://home.example.test"),
    ).rejects.toThrow(/https/);
    expect(harness.flows).toEqual([]);
  });

  it("explains that Bastion's public page is not online, without contacting the server", async () => {
    const server = await fakeServer({ mode: "oauth-cimd" });
    let checks = 0;
    const harness = await createService(
      [
        entry("hosted", [
          {
            id: "hosted",
            name: "Synthetic Hosted",
            target: { ask: "https-base", path: "/api/mcp", label: "Address", placeholder: "" },
            form: "login-metadata",
            defaultSelected: true,
          },
        ]),
      ],
      {
        hostedClient: async () => {
          checks += 1;
          return false;
        },
      },
    );
    const started = await harness.service.startCatalogConnection(
      "hosted",
      "hosted",
      "https://home.example.test",
    );
    expect(started).toMatchObject({
      stage: "explained",
      explanation: HOSTED_UNAVAILABLE,
      target: "https://home.example.test/api/mcp",
      canChooseMethod: false,
      canUseKey: false,
    });
    expect(HOSTED_UNAVAILABLE).toMatch(/bastion\.oddworks\.space/);
    expect(HOSTED_UNAVAILABLE).toMatch(/Nothing was saved/);
    expect(checks).toBe(1);
    expect(server.requests).toEqual([]);
    expect(harness.service.list()).toEqual([]);
  });

  it("refuses a Home Assistant address over plain http", async () => {
    const harness = await createService(
      SERVICE_CATALOG.filter((candidate) => candidate.id === "home-assistant"),
      { hostedClient: async () => true },
    );
    for (const answer of ["http://homeassistant.local:8123", "http://192.168.1.20:8123"]) {
      await expect(
        harness.service.startCatalogConnection("home-assistant", "home-assistant", answer),
      ).rejects.toThrow(/https/);
    }
    expect(harness.flows).toEqual([]);
  });

  it("starts the local files command with the folder as one argument, without running it", async () => {
    const harness = await createService(
      SERVICE_CATALOG.filter((candidate) => candidate.id === "local-files"),
    );
    const started = await harness.service.startCatalogConnection(
      "local-files",
      "local-files",
      "/Users/someone/My Notes",
    );
    expect(started).toMatchObject({ stage: "confirm-command", kind: "command" });
    expect(started.command?.args).toEqual([
      "-y",
      "@modelcontextprotocol/server-filesystem@2.5.0",
      "/Users/someone/My Notes",
    ]);
    expect(started.command?.pinned).toBe(true);
    await harness.service.direct.cancel(started.flowId);
  });

  it("saves nothing when cancelled at the preview", async () => {
    const server = await fakeServer({ mode: "open" });
    const harness = await createService([
      entry("open", [
        {
          id: "open",
          name: "Synthetic Open",
          target: server.url,
          form: "auto",
          defaultSelected: true,
        },
      ]),
    ]);
    const started = await harness.service.startCatalogConnection("open", "open");
    const listed = await harness.service.direct.confirm(started.flowId);
    expect(listed.flow?.stage).toBe("preview");
    await harness.service.direct.cancel(started.flowId);
    expect(harness.service.list()).toEqual([]);
    expect(harness.flows.at(-1)).toBeNull();
  });

  it("goes to the own-app sign-in when the server lists its tools without credentials", async () => {
    const catalog: CatalogEntry[] = [];
    const harness = await createService(catalog);
    const server = await fakeServer({
      mode: "oauth-preregistered",
      openListing: true,
      clients: [
        {
          client_id: "own-client-SYNTH",
          client_secret: CLIENT_SECRET,
          redirect_uris: [directRedirectUrl(harness.redirectPort)],
        },
      ],
    });
    catalog.push(
      entry(
        "goo",
        [
          {
            id: "mail",
            name: "Synthetic Mail",
            target: server.url,
            form: "login-own-client",
            authorizationServer: server.origin,
            scopes: "mail.readonly",
            defaultSelected: true,
          },
        ],
        { name: "Synthetic Goo", requirements: ["own-app"] },
      ),
    );
    const { service } = harness;
    const started = await service.startCatalogConnection("goo", "mail");
    // The probe found an open listing; the catalog still asks for the person's own app.
    expect(started).toMatchObject({
      stage: "choose-method",
      explanation: ownAppExplanation("Synthetic Goo"),
      canUseKey: false,
      config: {
        form: "login",
        authorizationServer: server.origin,
        scopes: "mail.readonly",
      },
    });
    const ready = await service.direct.configure(started.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
      clientSecret: CLIENT_SECRET,
      authorizationServer: server.origin,
      scopes: "mail.readonly",
    });
    expect(ready.stage).toBe("needs-login");
    const listed = await service.direct.login(started.flowId);
    expect(listed).toMatchObject({ stage: "preview", error: null });
    expect(server.oauth.authorizeRequests[0]?.get("scope")).toBe("mail.readonly");
    const saved = await service.direct.confirm(started.flowId);
    expect(saved.connection).toMatchObject({
      name: "Synthetic Mail",
      reference: {
        auth: "oauth",
        login: {
          client: "own",
          clientId: "own-client-SYNTH",
          authorizationServer: server.origin,
          scopes: "mail.readonly",
        },
      },
    });
    await expect(service.test(saved.connection?.id ?? "")).resolves.toMatchObject({
      state: "available",
    });
    expect(JSON.stringify(harness.flows)).not.toContain(CLIENT_SECRET);
  });
});

describe("an address the catalog knows", () => {
  async function ownAppSetup() {
    const catalog: CatalogEntry[] = [];
    const harness = await createService(catalog);
    const server = await fakeServer({
      mode: "oauth-preregistered",
      openListing: true,
      clients: [
        {
          client_id: "own-client-SYNTH",
          client_secret: CLIENT_SECRET,
          redirect_uris: [directRedirectUrl(harness.redirectPort)],
        },
      ],
    });
    const goo = entry(
      "goo",
      [
        {
          id: "mail",
          name: "Synthetic Mail",
          target: server.url,
          form: "login-own-client",
          authorizationServer: server.origin,
          scopes: "mail.readonly",
          authorizationParams: { access_type: "offline", prompt: "consent" },
          defaultSelected: true,
        },
      ],
      { name: "Synthetic Goo", requirements: ["own-app"], clientGroup: "goo" },
    );
    catalog.push(goo);
    return { harness, server, catalog, goo };
  }

  /** Saves the own-app server from the catalog; returns its connection id. */
  async function saveFromCatalog(service: ConnectionsService, origin: string): Promise<string> {
    const started = await service.startCatalogConnection("goo", "mail");
    await service.direct.configure(started.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
      clientSecret: CLIENT_SECRET,
      authorizationServer: origin,
      scopes: "mail.readonly",
    });
    expect((await service.direct.login(started.flowId)).stage).toBe("preview");
    return (await service.direct.confirm(started.flowId)).connection?.id ?? "";
  }

  it("takes a pasted address of an own-app server to the own-app sign-in, not to confirm-open", async () => {
    const { harness, server } = await ownAppSetup();
    const pasted = await harness.service.direct.start(`${server.url}/`);
    expect(pasted).toMatchObject({
      stage: "choose-method",
      explanation: ownAppExplanation("Synthetic Goo"),
      canUseKey: false,
      catalog: { entryId: "goo", serverId: "mail" },
      config: { form: "login", authorizationServer: server.origin, scopes: "mail.readonly" },
    });
  });

  it("applies the catalog to an address the assistant proposes", async () => {
    const { harness, server } = await ownAppSetup();
    // The assistant's proposal of a local address waits for the person first.
    const proposed = await harness.service.direct.start(server.url, null, { confirmLocal: true });
    expect(proposed).toMatchObject({
      stage: "confirm-address",
      catalog: { entryId: "goo", serverId: "mail" },
    });
    await harness.service.direct.confirm(proposed.flowId);
    expect(harness.service.direct.snapshot()).toMatchObject({
      stage: "choose-method",
      explanation: ownAppExplanation("Synthetic Goo"),
      config: { form: "login" },
    });
  });

  it("connects an own-app server again through its sign-in, with access_type and prompt", async () => {
    const { harness, server } = await ownAppSetup();
    const { service } = harness;
    const id = await saveFromCatalog(service, server.origin);
    const again = await service.reconnect(id);
    // The server lists its tools without credentials: the saved sign-in is kept anyway.
    expect(again).toMatchObject({
      stage: "needs-login",
      catalog: { entryId: "goo", serverId: "mail" },
      explanation: ownAppReusedExplanation("Synthetic Goo", "own-client-SYNTH"),
      config: { form: "login", clientId: "own-client-SYNTH", hasClientSecret: true },
    });
    expect((await service.direct.login(again.flowId)).stage).toBe("preview");
    const authorize = server.oauth.authorizeRequests[1];
    expect(authorize?.get("access_type")).toBe("offline");
    expect(authorize?.get("prompt")).toBe("consent");
    const saved = (await service.direct.confirm(again.flowId)).connection;
    expect(saved?.id).toBe(id);
    expect(saved?.reference).toMatchObject({
      auth: "oauth",
      login: { client: "own", clientId: "own-client-SYNTH" },
    });
    expect(JSON.stringify(harness.flows)).not.toContain(CLIENT_SECRET);
  });

  it("edits an own-app server with its guide and keeps its sign-in", async () => {
    const { harness, server } = await ownAppSetup();
    const { service } = harness;
    const id = await saveFromCatalog(service, server.origin);
    const editing = await service.editDirect(id);
    expect(editing).toMatchObject({
      stage: "choose-method",
      editOf: id,
      catalog: { entryId: "goo", serverId: "mail" },
      config: { form: "login", clientId: "own-client-SYNTH", hasClientSecret: true },
    });
    const ready = await service.direct.configure(editing.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
      authorizationServer: server.origin,
      scopes: "mail.readonly",
    });
    // The saved sign-in, unchanged, is tested again: it is never dropped to open.
    expect(ready).toMatchObject({
      stage: "preview",
      catalog: { entryId: "goo", serverId: "mail" },
    });
    const saved = (await service.direct.confirm(editing.flowId)).connection;
    expect(saved?.reference).toMatchObject({ auth: "oauth", login: { client: "own" } });
    expect(JSON.stringify(harness.flows)).not.toContain(CLIENT_SECRET);
  });

  it("never drops a saved sign-in to open when the server now lists its tools without one", async () => {
    const { harness, server, catalog } = await ownAppSetup();
    const { service } = harness;
    const id = await saveFromCatalog(service, server.origin);
    // Off the catalog now: only the saved sign-in says how it connects.
    catalog.splice(0, catalog.length);
    const again = await service.reconnect(id);
    expect(again).toMatchObject({
      stage: "needs-login",
      explanation: SAVED_LOGIN_KEPT,
      catalog: null,
      config: { form: "login", clientId: "own-client-SYNTH" },
    });
    expect((await service.direct.login(again.flowId)).stage).toBe("preview");
    const saved = (await service.direct.confirm(again.flowId)).connection;
    expect(saved?.reference).toMatchObject({ auth: "oauth", login: { client: "own" } });
  });
});

/** Every value of a saved sign-in that must never leave the vault. */
async function vaultValues(harness: Harness, id: string): Promise<string[]> {
  const saved = await harness.secrets.get(id);
  if (saved?.kind !== "oauth") return [];
  return [saved.tokens.access_token, saved.tokens.refresh_token, saved.client.client_secret].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
}

/** One service with two servers (two paths of the same fake), sharing the person's app. */
function groupEntry(
  id: string,
  server: FakeMcpServer,
  options: { authorizationServer?: string; scopes?: string } = {},
): CatalogEntry {
  const base = {
    form: "login-own-client" as const,
    ...(options.authorizationServer ? { authorizationServer: options.authorizationServer } : {}),
    scopes: options.scopes ?? "mail.readonly",
    authorizationParams: { access_type: "offline" as const, prompt: "consent" as const },
    defaultSelected: true,
  };
  return entry(
    id,
    [
      { ...base, id: "mail", name: `${id} Mail`, target: server.url },
      { ...base, id: "drive", name: `${id} Drive`, target: `${server.url}/drive` },
    ],
    { name: `Synthetic ${id}`, requirements: ["own-app"], clientGroup: id },
  );
}

describe("own app shared by several servers", () => {
  async function ownAppServer(harness: Harness, options: Partial<FakeMcpOptions> = {}) {
    return fakeServer({
      mode: "oauth-preregistered",
      openListing: true,
      extraPaths: ["/mcp/drive"],
      clients: [
        {
          client_id: "own-client-SYNTH",
          client_secret: CLIENT_SECRET,
          redirect_uris: [directRedirectUrl(harness.redirectPort)],
        },
      ],
      ...options,
    });
  }

  it("signs in with the pinned scope, access_type and prompt, then reuses the app for the next server", async () => {
    const catalog: CatalogEntry[] = [];
    const harness = await createService(catalog);
    const server = await ownAppServer(harness);
    catalog.push(groupEntry("goo", server, { authorizationServer: server.origin }));
    const { service } = harness;

    const first = await service.startCatalogConnection("goo", "mail");
    expect(first).toMatchObject({
      stage: "choose-method",
      config: { clientId: null, hasClientSecret: false },
    });
    await service.direct.configure(first.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
      clientSecret: CLIENT_SECRET,
      authorizationServer: server.origin,
      scopes: "mail.readonly",
    });
    expect((await service.direct.login(first.flowId)).stage).toBe("preview");
    const authorize = server.oauth.authorizeRequests[0];
    expect(authorize?.get("scope")).toBe("mail.readonly");
    expect(authorize?.get("access_type")).toBe("offline");
    expect(authorize?.get("prompt")).toBe("consent");
    expect(harness.opened[0]).toContain("access_type=offline");
    const mail = (await service.direct.confirm(first.flowId)).connection;
    expect(mail?.reference).toMatchObject({
      login: { client: "own", clientId: "own-client-SYNTH" },
    });

    // The second server of the same service: the app is offered again, its secret kept saved.
    const second = await service.startCatalogConnection("goo", "drive");
    expect(second).toMatchObject({
      stage: "needs-login",
      explanation: ownAppReusedExplanation("Synthetic goo", "own-client-SYNTH"),
      canChooseMethod: true,
      config: {
        form: "login",
        clientId: "own-client-SYNTH",
        hasClientSecret: true,
        authorizationServer: server.origin,
        scopes: "mail.readonly",
      },
    });
    // Signed in without typing the client again.
    expect((await service.direct.login(second.flowId)).stage).toBe("preview");
    expect(server.oauth.authorizeRequests[1]?.get("client_id")).toBe("own-client-SYNTH");
    expect(server.oauth.authorizeRequests[1]?.get("access_type")).toBe("offline");
    expect(server.oauth.tokenAuth).toEqual(["basic", "basic"]);
    const drive = (await service.direct.confirm(second.flowId)).connection;
    expect(drive?.id).not.toBe(mail?.id);
    await expect(harness.secrets.get(drive?.id ?? "")).resolves.toMatchObject({
      client: { client_id: "own-client-SYNTH", client_secret: CLIENT_SECRET },
    });

    // The prefilled form keeps the saved secret when its field is left empty.
    const third = await service.reconnect(drive?.id ?? "");
    const kept = await service.direct.configure(third.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
      authorizationServer: server.origin,
      scopes: "mail.readonly",
    });
    expect(kept).toMatchObject({ stage: "needs-login", config: { hasClientSecret: true } });
    await service.direct.cancel(third.flowId);

    const visible = JSON.stringify(harness.flows);
    expect(visible).not.toContain(CLIENT_SECRET);
    for (const id of [mail?.id ?? "", drive?.id ?? ""]) {
      for (const value of await vaultValues(harness, id)) expect(visible).not.toContain(value);
    }
  });

  it("reuses the app by the provider the server named when the catalog pins none (Slack)", async () => {
    const catalog: CatalogEntry[] = [];
    const harness = await createService(catalog);
    const server = await ownAppServer(harness, { openListing: false });
    catalog.push(groupEntry("chat", server));
    const { service } = harness;
    const first = await service.startCatalogConnection("chat", "mail");
    expect(first).toMatchObject({ stage: "choose-method", config: { clientId: null } });
    await service.direct.configure(first.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
      clientSecret: CLIENT_SECRET,
      scopes: "mail.readonly",
    });
    await service.direct.login(first.flowId);
    const saved = (await service.direct.confirm(first.flowId)).connection;
    expect(saved?.reference).toMatchObject({ login: { client: "own" } });
    expect(
      saved?.reference.kind === "direct" && saved.reference.transport !== "stdio"
        ? saved.reference.login?.authorizationServer
        : "none",
    ).toBeUndefined();

    const second = await service.startCatalogConnection("chat", "drive");
    expect(second).toMatchObject({
      stage: "needs-login",
      config: { clientId: "own-client-SYNTH", hasClientSecret: true },
    });
    expect((await service.direct.login(second.flowId)).stage).toBe("preview");
    expect(JSON.stringify(harness.flows)).not.toContain(CLIENT_SECRET);
  });

  it("never offers an app saved for another authorization server", async () => {
    const catalog: CatalogEntry[] = [];
    const harness = await createService(catalog);
    const server = await ownAppServer(harness);
    const other = await ownAppServer(harness);
    catalog.push(groupEntry("goo", server, { authorizationServer: server.origin }));
    catalog.push({
      ...groupEntry("goo2", other, { authorizationServer: other.origin }),
      clientGroup: "goo",
    });
    const { service } = harness;
    const first = await service.startCatalogConnection("goo", "mail");
    await service.direct.configure(first.flowId, {
      form: "login",
      clientId: "own-client-SYNTH",
      clientSecret: CLIENT_SECRET,
      authorizationServer: server.origin,
      scopes: "mail.readonly",
    });
    await service.direct.login(first.flowId);
    expect((await service.direct.confirm(first.flowId)).connection).not.toBeNull();

    // Same group, same Client ID at another provider: nothing is prefilled.
    const elsewhere = await service.startCatalogConnection("goo2", "mail");
    expect(elsewhere).toMatchObject({
      stage: "choose-method",
      config: { clientId: null, hasClientSecret: false, authorizationServer: other.origin },
    });
    expect(JSON.stringify(harness.flows)).not.toContain(CLIENT_SECRET);
  });
});

describe("sign-in with Bastion's public client record", () => {
  function hostedEntry(server: FakeMcpServer): CatalogEntry {
    return entry(
      "home",
      [
        {
          id: "home",
          name: "Synthetic Home",
          target: server.url,
          form: "login-metadata",
          defaultSelected: true,
        },
      ],
      { requirements: ["own-instance", "hosted-page"] },
    );
  }

  it("signs in with the document URL as client, saves it, renews without a secret and connects again the same way", async () => {
    const server = await fakeServer({ mode: "oauth-cimd" });
    let checks = 0;
    const harness = await createService([hostedEntry(server)], {
      hostedClient: async () => {
        checks += 1;
        return true;
      },
      hostedBrowser: true,
    });
    const { service } = harness;
    const started = await service.startCatalogConnection("home", "home");
    expect(checks).toBe(1);
    expect(started).toMatchObject({
      stage: "needs-login",
      explanation: HOSTED_LOGIN_EXPLANATION,
    });
    const listed = await service.direct.login(started.flowId);
    expect(listed).toMatchObject({ stage: "preview", error: null });
    const authorize = server.oauth.authorizeRequests[0];
    expect(authorize?.get("client_id")).toBe(BASTION_CLIENT_METADATA_URL);
    expect(authorize?.get("redirect_uri")).toBe(BASTION_HOSTED_CALLBACK_URL);
    expect(authorize?.get("code_challenge_method")).toBe("S256");
    expect(authorize?.get("state")).toBeTruthy();
    expect(server.oauth.registrations).toBe(0);
    expect(server.oauth.tokenAuth).toEqual(["none"]);

    const saved = (await service.direct.confirm(started.flowId)).connection;
    const id = saved?.id ?? "";
    expect(saved?.reference).toMatchObject({
      auth: "oauth",
      login: { client: "registered", clientId: BASTION_CLIENT_METADATA_URL },
    });
    const secret = await harness.secrets.get(id);
    expect(secret).toMatchObject({
      kind: "oauth",
      client: { client_id: BASTION_CLIENT_METADATA_URL },
    });
    expect(secret?.kind === "oauth" && "client_secret" in secret.client).toBe(false);
    const firstValues = await vaultValues(harness, id);

    // The token stops working: the renewal sends no secret.
    server.oauth.expireAccessTokens();
    expect((await call(service, id)).success).toBe(true);
    expect(server.oauth.refreshes).toBe(1);
    expect(server.oauth.tokenAuth).toEqual(["none", "none"]);

    // Connecting again recognises the document URL, checks the page again and uses it.
    const again = await service.reconnect(id);
    expect(checks).toBe(2);
    expect(again).toMatchObject({ stage: "needs-login", explanation: HOSTED_LOGIN_EXPLANATION });
    expect((await service.direct.login(again.flowId)).stage).toBe("preview");
    expect(server.oauth.authorizeRequests[1]?.get("client_id")).toBe(BASTION_CLIENT_METADATA_URL);
    expect(server.oauth.authorizeRequests[1]?.get("redirect_uri")).toBe(
      BASTION_HOSTED_CALLBACK_URL,
    );
    const reconnected = (await service.direct.confirm(again.flowId)).connection;
    expect(reconnected?.id).toBe(id);
    expect(reconnected?.reference).toMatchObject({
      login: { client: "registered", clientId: BASTION_CLIENT_METADATA_URL },
    });

    const visible = JSON.stringify(harness.flows);
    for (const value of [...firstValues, ...(await vaultValues(harness, id))]) {
      expect(visible).not.toContain(value);
    }
  });

  it("does not connect again when the page went offline meanwhile", async () => {
    const server = await fakeServer({ mode: "oauth-cimd" });
    let online = true;
    const harness = await createService([hostedEntry(server)], {
      hostedClient: async () => online,
      hostedBrowser: true,
    });
    const { service } = harness;
    const started = await service.startCatalogConnection("home", "home");
    await service.direct.login(started.flowId);
    const id = (await service.direct.confirm(started.flowId)).connection?.id ?? "";
    online = false;
    const requests = server.requests.length;
    const again = await service.reconnect(id);
    expect(again).toMatchObject({ stage: "explained", explanation: HOSTED_UNAVAILABLE });
    expect(server.requests.length).toBe(requests);
    // The saved connection is left as it was.
    expect(service.get(id)?.reference).toMatchObject({
      login: { client: "registered", clientId: BASTION_CLIENT_METADATA_URL },
    });
  });
});

function call(service: ConnectionsService, connectionId: string) {
  return service.handleTool({
    threadId: "thread-any",
    turnId: "turn-1",
    callId: "call-1",
    namespace: "bastion_connections",
    tool: "call_connection_tool",
    arguments: { connectionId, tool: "list_items" },
  });
}
