// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";
import { loopbackDirectEnv } from "./loopback-env";

const LOOPBACK = "127.0.0.1,localhost";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("loopbackDirectEnv", () => {
  const lists = (environment: NodeJS.ProcessEnv) => {
    const { NO_PROXY, no_proxy } = loopbackDirectEnv(environment);
    return [NO_PROXY, no_proxy];
  };

  it("keeps loopback addresses from the proxy and the rest of the environment as it is", () => {
    expect(
      loopbackDirectEnv({ PATH: "/bin", HTTP_PROXY: "http://proxy:3128", GONE: undefined }),
    ).toEqual({
      PATH: "/bin",
      HTTP_PROXY: "http://proxy:3128",
      NO_PROXY: LOOPBACK,
      no_proxy: LOOPBACK,
    });
  });

  it("keeps what the person had in each, first and as written", () => {
    expect(lists({ NO_PROXY: "corp.example, .internal", no_proxy: "10.0.0.0/8" })).toEqual([
      `corp.example, .internal,${LOOPBACK}`,
      `10.0.0.0/8,${LOOPBACK}`,
    ]);
    expect(lists({ NO_PROXY: "corp.example,", no_proxy: "a b" })).toEqual([
      `corp.example,${LOOPBACK}`,
      `a b,${LOOPBACK}`,
    ]);
  });

  it.each(["NO_PROXY", "no_proxy", "No_Proxy"])(
    "gives both names what the person had in %s alone",
    (name) => {
      const both = [`corp.example,${LOOPBACK}`, `corp.example,${LOOPBACK}`];
      expect(lists({ [name]: "corp.example" })).toEqual(both);
      expect(lists({ NO_PROXY: "", no_proxy: "", [name]: "corp.example" })).toEqual(both);
    },
  );

  it("leaves a list that is * alone", () => {
    expect(lists({ NO_PROXY: "*", no_proxy: "corp.example" })).toEqual([
      "*",
      `corp.example,${LOOPBACK}`,
    ]);
    expect(lists({ no_proxy: "*" })).toEqual(["*", "*"]);
  });

  it("adds nothing twice", () => {
    expect(lists({ NO_PROXY: "LOCALHOST,corp.example", no_proxy: "localhost, 127.0.0.1" })).toEqual(
      ["LOCALHOST,corp.example,127.0.0.1", "localhost, 127.0.0.1"],
    );
    const once = loopbackDirectEnv({ NO_PROXY: "corp.example" });
    expect(loopbackDirectEnv(once)).toEqual(once);
    // Neither a port nor a longer name says it for every loopback address.
    expect(lists({ NO_PROXY: "localhost:3000,mylocalhost" })[0]).toBe(
      `localhost:3000,mylocalhost,${LOOPBACK}`,
    );
  });

  // Codex reads the list between commas only: to it, addresses separated by spaces are one entry
  // that matches nothing.
  it.each([
    "127.0.0.1 localhost",
    "127.0.0.1 corp.example",
    "LOCALHOST corp.example",
    "corp.example localhost, 10.0.0.1 127.0.0.1",
  ])("adds an address that is not an entry of its own between commas: %s", (list) => {
    const both = [`${list},${LOOPBACK}`, `${list},${LOOPBACK}`];
    expect(lists({ NO_PROXY: list })).toEqual(both);
    expect(lists({ no_proxy: list })).toEqual(both);
  });

  it("changes nothing in Bastion's own environment", () => {
    vi.stubEnv("NO_PROXY", "corp.example");
    vi.stubEnv("no_proxy", undefined);
    const before = { ...process.env };
    expect(loopbackDirectEnv().NO_PROXY).toBe(`corp.example,${LOOPBACK}`);
    expect({ ...process.env }).toEqual(before);
  });
});
