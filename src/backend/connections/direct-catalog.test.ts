// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { directRedirectUrl } from "../../shared/connections";
import type { DirectAddSnapshot } from "../../shared/ipc";
import { type CatalogEntry, SERVICE_CATALOG } from "../../shared/service-catalog";
import type { SecretVault } from "../secret-vault";
import type { CodexOriginBridge } from "./codex-origin";
import { ConnectionStore } from "./connection-store";
import { CATALOG_ANSWER_REFUSED, CATALOG_UNKNOWN, ConnectionsService } from "./connections-service";
import { DirectClientPool } from "./direct-client";
import {
  CATALOG_KEY_EXPLANATION,
  HOSTED_PAGE_PENDING,
  ownAppExplanation,
  RISK_NOT_ACCEPTED,
} from "./direct-flow";
import { DirectSecretStore } from "./direct-secrets";
import { saveRenewedSecret } from "./direct-wiring";
import {
  approvingBrowser,
  type FakeMcpOptions,
  type FakeMcpServer,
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
}

/** A service whose catalog holds the test entries and the real closed and checked ones. */
async function createService(catalog: CatalogEntry[]): Promise<Harness> {
  catalog.push(...SERVICE_CATALOG.filter((entry) => entry.status !== "available"));
  const flows: Array<DirectAddSnapshot | null> = [];
  const redirectPort = await testRedirectPort();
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
    openExternal: approvingBrowser(),
    loginOptions: { timeoutMs: 10_000, redirectPort },
    onFlowChanged: (flow) => flows.push(flow),
    // The same array: a test may add an entry once its server runs.
    catalog,
  });
  await service.initialize();
  services.push(service);
  return { service, secrets, flows, redirectPort };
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

  it("explains that a sign-in through Bastion's public page is not available yet", async () => {
    const server = await fakeServer({ mode: "open" });
    const harness = await createService([
      entry("hosted", [
        {
          id: "hosted",
          name: "Synthetic Hosted",
          target: { ask: "https-base", path: "/api/mcp", label: "Address", placeholder: "" },
          form: "login-metadata",
          defaultSelected: true,
        },
      ]),
    ]);
    const started = await harness.service.startCatalogConnection(
      "hosted",
      "hosted",
      "https://home.example.test",
    );
    expect(started).toMatchObject({
      stage: "explained",
      explanation: HOSTED_PAGE_PENDING,
      target: "https://home.example.test/api/mcp",
      canChooseMethod: false,
    });
    expect(server.requests).toEqual([]);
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
    // Pasted as an address, the same server looks open (it lists its tools without a sign-in).
    expect((await service.direct.start(server.url)).stage).toBe("confirm-open");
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
