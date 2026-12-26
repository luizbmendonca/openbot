import { describe, expect, it } from "vitest";
import {
  CatalogTargetError,
  findCatalogServer,
  findCatalogServerByUrl,
  isConnectable,
  REQUIREMENT_LABELS,
  resolveCatalogTarget,
  SERVICE_CATALOG,
  searchCatalog,
} from "./service-catalog";

const FIRST_BATCH = [
  "google",
  "notion",
  "github",
  "linear",
  "slack",
  "atlassian",
  "stripe",
  "zapier",
  "home-assistant",
  "local-files",
];

function server(entryId: string, serverId: string) {
  const found = findCatalogServer(entryId, serverId);
  if (!found) throw new Error(`missing ${entryId}/${serverId}`);
  return found;
}

describe("service catalog invariants", () => {
  it("holds the first batch, Figma closed and Microsoft 365 being checked", () => {
    const ids = SERVICE_CATALOG.map((entry) => entry.id);
    for (const id of FIRST_BATCH) expect(ids).toContain(id);
    expect(SERVICE_CATALOG.find((entry) => entry.id === "figma")?.status).toBe("closed");
    expect(SERVICE_CATALOG.find((entry) => entry.id === "microsoft-365")?.status).toBe("checking");
  });

  it("has unique entry ids and unique server ids within each entry", () => {
    const ids = SERVICE_CATALOG.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of SERVICE_CATALOG) {
      expect(entry.id).toMatch(/^[a-z0-9-]+$/);
      const serverIds = entry.servers.map((item) => item.id);
      expect(new Set(serverIds).size).toBe(serverIds.length);
      for (const id of serverIds) expect(id).toMatch(/^[a-z0-9-]+$/);
    }
  });

  it("lists only servers maintained by the service or the MCP project, with dated official sources", () => {
    for (const entry of SERVICE_CATALOG) {
      expect(["service", "mcp-project"]).toContain(entry.maintainer);
      expect(entry.groups.length).toBeGreaterThan(0);
      for (const group of entry.groups) expect(["work", "personal"]).toContain(group);
      expect(entry.sources.length).toBeGreaterThan(0);
      for (const item of entry.sources) {
        expect(new URL(item.url).protocol).toBe("https:");
        expect(item.checkedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      }
      for (const requirement of entry.requirements) {
        expect(REQUIREMENT_LABELS[requirement]).toBeTruthy();
      }
    }
  });

  it("uses https addresses and pinned commands", () => {
    for (const entry of SERVICE_CATALOG) {
      for (const item of entry.servers) {
        const targets =
          typeof item.target === "string"
            ? [item.target, item.readOnlyTarget]
            : [item.readOnlyTarget];
        for (const target of targets) {
          if (!target) continue;
          const url = new URL(target);
          expect(url.protocol).toBe("https:");
          expect(url.username || url.password || url.search).toBe("");
        }
        if (typeof item.target !== "string" && item.target.ask === "folder") {
          const pkg = item.target.args.find((arg) => arg.startsWith("@"));
          expect(pkg).toMatch(/@\d+\.\d+\.\d+$/);
        }
        if (item.authorizationServer) {
          expect(new URL(item.authorizationServer).protocol).toBe("https:");
        }
        if (item.risk) expect(item.defaultSelected).toBe(false);
      }
    }
  });

  it("gives every own-app entry a guide, a console, scopes and a client group", () => {
    for (const entry of SERVICE_CATALOG) {
      const ownClient = entry.servers.filter((item) => item.form === "login-own-client");
      if (!ownClient.length) continue;
      expect(entry.requirements).toContain("own-app");
      expect(entry.ownApp?.steps.length).toBeGreaterThan(2);
      expect(new URL(entry.ownApp?.consoleUrl ?? "").protocol).toBe("https:");
      expect(entry.clientGroup).toBeTruthy();
      for (const item of ownClient) expect(item.scopes).toBeTruthy();
    }
    for (const item of SERVICE_CATALOG.find((entry) => entry.id === "google")?.servers ?? []) {
      expect(item.authorizationServer).toBe("https://accounts.google.com");
      expect(item.authorizationParams).toEqual({ access_type: "offline", prompt: "consent" });
      expect(item.scopes).toMatch(/readonly/);
    }
  });

  it("does not let closed or checking entries connect", () => {
    for (const entry of SERVICE_CATALOG) {
      if (entry.status === "available") {
        expect(entry.servers.length).toBeGreaterThan(0);
        expect(isConnectable(entry)).toBe(true);
      } else {
        expect(entry.servers).toEqual([]);
        expect(isConnectable(entry)).toBe(false);
        expect(entry.closedReason).toBeTruthy();
        expect(entry.originPath).toBeTruthy();
      }
    }
  });

  it("selects Gmail, Drive and Calendar by default and the other Google servers not", () => {
    const google = SERVICE_CATALOG.find((entry) => entry.id === "google");
    expect(google?.servers.filter((item) => item.defaultSelected).map((item) => item.id)).toEqual([
      "gmail",
      "drive",
      "calendar",
    ]);
  });
});

describe("searchCatalog", () => {
  it("finds by name and alias, ignoring case and accents", () => {
    expect(searchCatalog("google").map((entry) => entry.id)).toEqual(["google"]);
    expect(searchCatalog("GMAIL").map((entry) => entry.id)).toEqual(["google"]);
    expect(searchCatalog("jira").map((entry) => entry.id)).toEqual(["atlassian"]);
    expect(searchCatalog("Arquívos").map((entry) => entry.id)).toEqual(["local-files"]);
    expect(searchCatalog("figma").map((entry) => entry.id)).toEqual(["figma"]);
  });

  it("lists everything for an empty query and nothing for an unknown one", () => {
    expect(searchCatalog("  ")).toHaveLength(SERVICE_CATALOG.length);
    expect(searchCatalog("no-such-service-xyz")).toEqual([]);
  });
});

describe("resolveCatalogTarget", () => {
  it("prefers the read-only address", () => {
    const { entry, server: linear } = server("linear", "linear");
    expect(resolveCatalogTarget(entry, linear)).toEqual({
      kind: "http",
      url: "https://mcp.linear.app/mcp/readonly",
    });
  });

  it("builds Home Assistant's address from an https base", () => {
    const { entry, server: ha } = server("home-assistant", "home-assistant");
    expect(resolveCatalogTarget(entry, ha, "https://home.example.test/")).toEqual({
      kind: "http",
      url: "https://home.example.test/api/mcp",
    });
    expect(resolveCatalogTarget(entry, ha, "https://home.example.test:8443/api/mcp")).toEqual({
      kind: "http",
      url: "https://home.example.test:8443/api/mcp",
    });
    for (const bad of [
      "",
      "home.example.test",
      "http://home.example.test",
      "https://user:pw@home.example.test",
      "https://home.example.test/?token=abc",
      "https://home.example.test/#x",
    ]) {
      expect(() => resolveCatalogTarget(entry, ha, bad)).toThrow(CatalogTargetError);
    }
  });

  it("passes the folder as the pinned command's last argument", () => {
    const { entry, server: files } = server("local-files", "local-files");
    expect(resolveCatalogTarget(entry, files, "/Users/someone/My Notes")).toEqual({
      kind: "command",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem@2.5.0", "/Users/someone/My Notes"],
    });
    for (const bad of ["", "Documents", "~/Documents", "/tmp/$HOME", "/tmp/a\nb"]) {
      expect(() => resolveCatalogTarget(entry, files, bad)).toThrow(CatalogTargetError);
    }
  });

  it("refuses entries that cannot connect", () => {
    const figma = SERVICE_CATALOG.find((entry) => entry.id === "figma");
    if (!figma) throw new Error("missing figma");
    expect(() =>
      resolveCatalogTarget(figma, {
        id: "x",
        name: "x",
        target: "https://mcp.figma.com/mcp",
        form: "auto",
        defaultSelected: true,
      }),
    ).toThrow(CatalogTargetError);
  });
});

describe("findCatalogServerByUrl", () => {
  const ids = (url: string) => {
    const found = findCatalogServerByUrl(url);
    return found ? `${found.entry.id}/${found.server.id}` : null;
  };

  it("finds a server by its address or read-only address, trailing slash or not", () => {
    expect(ids("https://gmailmcp.googleapis.com/mcp/v1")).toBe("google/gmail");
    expect(ids("https://GMAILMCP.googleapis.com/mcp/v1/")).toBe("google/gmail");
    expect(ids("https://api.githubcopilot.com/mcp")).toBe("github/github");
    expect(ids("https://api.githubcopilot.com/mcp/readonly")).toBe("github/github");
    expect(ids("https://mcp.linear.app/mcp/readonly")).toBe("linear/linear");
    expect(ids("https://mcp.atlassian.com/v2/mcp")).toBe("atlassian/atlassian");
  });

  it("finds nothing for an unknown, malformed or credential-carrying address", () => {
    expect(ids("https://mcp.example.com/mcp")).toBeNull();
    expect(ids("not an address")).toBeNull();
    expect(ids("https://user:pw@gmailmcp.googleapis.com/mcp/v1")).toBeNull();
    expect(ids("https://gmailmcp.googleapis.com/mcp/v1?x=1")).toBeNull();
  });
});
