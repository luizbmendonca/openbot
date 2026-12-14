// @vitest-environment node

import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { guardedFetch } from "./direct-url";
import {
  type ManualRequestLike,
  type ManualRequestOptions,
  manualRedirectFetch,
} from "./manual-redirect-fetch";

type Route =
  | { redirect: { status: number; location: string } }
  | { status: number; body: string; headers?: Record<string, string> };

/** A stand-in for Electron's net.request with redirect: "manual": a redirect emits "redirect". */
function fakeNet(routes: Record<string, Route>) {
  const sent: { options: ManualRequestOptions; headers: Record<string, string>; body: string }[] =
    [];
  const request = (options: ManualRequestOptions): ManualRequestLike => {
    const emitter = new EventEmitter();
    const record = { options, headers: {} as Record<string, string>, body: "" };
    sent.push(record);
    let aborted = false;
    return {
      on: (event, listener) => emitter.on(event, listener as (...args: unknown[]) => void),
      setHeader: (name, value) => {
        record.headers[name.toLowerCase()] = value;
      },
      write: (chunk) => {
        record.body += chunk.toString();
      },
      abort: () => {
        aborted = true;
      },
      end: () => {
        const route = routes[options.url];
        setTimeout(() => {
          if (aborted) return;
          if (!route) {
            emitter.emit("error", new Error("net::ERR_CONNECTION_REFUSED"));
            return;
          }
          if ("redirect" in route) {
            const location = new URL(route.redirect.location, options.url).href;
            emitter.emit("redirect", route.redirect.status, options.method, location, {
              location: [route.redirect.location],
            });
            return;
          }
          const incoming = new EventEmitter();
          emitter.emit(
            "response",
            Object.assign(incoming, {
              statusCode: route.status,
              statusMessage: "",
              headers: route.headers ?? {},
            }),
          );
          setTimeout(() => {
            incoming.emit("data", Buffer.from(route.body));
            incoming.emit("end");
          }, 0);
        }, 0);
      },
    };
  };
  return { request, sent };
}

const unused = async (): Promise<Response> => {
  throw new Error("net.fetch should not be used for redirect: manual");
};

describe("manualRedirectFetch", () => {
  it("returns a redirect as a 3xx with its Location instead of failing", async () => {
    const net = fakeNet({
      "https://mcp.example.com/mcp": { redirect: { status: 307, location: "/v2/mcp" } },
    });
    const fetch = manualRedirectFetch({ request: net.request, fetch: unused });
    const response = await fetch("https://mcp.example.com/mcp", { redirect: "manual" });
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("/v2/mcp");
    expect(net.sent[0]?.options).toMatchObject({ redirect: "manual", credentials: "omit" });
  });

  it("lets guardedFetch follow a same-origin redirect keeping method, body and key", async () => {
    const net = fakeNet({
      "https://mcp.example.com/mcp": { redirect: { status: 308, location: "/v2/mcp" } },
      "https://mcp.example.com/v2/mcp": {
        status: 200,
        body: '{"jsonrpc":"2.0","id":1,"result":{}}',
        headers: { "content-type": "application/json" },
      },
    });
    const fetch = guardedFetch({
      allowLocal: false,
      fetch: manualRedirectFetch({ request: net.request, fetch: unused }),
    });
    const response = await fetch("https://mcp.example.com/mcp", {
      method: "POST",
      headers: { authorization: "Bearer k", "content-type": "application/json" },
      body: '{"jsonrpc":"2.0","id":1,"method":"initialize"}',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    expect(net.sent.map((item) => item.options.url)).toEqual([
      "https://mcp.example.com/mcp",
      "https://mcp.example.com/v2/mcp",
    ]);
    expect(net.sent[1]?.options.method).toBe("POST");
    expect(net.sent[1]?.headers.authorization).toBe("Bearer k");
    expect(net.sent[1]?.body).toContain("initialize");
  });

  it("never sends the key to another origin", async () => {
    const net = fakeNet({
      "https://mcp.example.com/mcp": {
        redirect: { status: 302, location: "https://evil.example.net/mcp" },
      },
    });
    const fetch = guardedFetch({
      allowLocal: false,
      fetch: manualRedirectFetch({ request: net.request, fetch: unused }),
    });
    await expect(
      fetch("https://mcp.example.com/mcp", { headers: { authorization: "Bearer k" } }),
    ).rejects.toThrow(/another address/);
    expect(net.sent).toHaveLength(1);
  });

  it("stops after three redirects", async () => {
    const net = fakeNet({
      "https://mcp.example.com/a": { redirect: { status: 302, location: "/b" } },
      "https://mcp.example.com/b": { redirect: { status: 302, location: "/c" } },
      "https://mcp.example.com/c": { redirect: { status: 302, location: "/d" } },
      "https://mcp.example.com/d": { redirect: { status: 302, location: "/e" } },
    });
    const fetch = guardedFetch({
      allowLocal: false,
      fetch: manualRedirectFetch({ request: net.request, fetch: unused }),
    });
    await expect(fetch("https://mcp.example.com/a")).rejects.toThrow(/too many/);
    expect(net.sent).toHaveLength(4);
  });

  it("serialises form bodies with their content type and reports network errors", async () => {
    const net = fakeNet({
      "https://auth.example.com/token": { status: 200, body: "{}" },
    });
    const fetch = manualRedirectFetch({ request: net.request, fetch: unused });
    await fetch("https://auth.example.com/token", {
      method: "POST",
      redirect: "manual",
      body: new URLSearchParams({ grant_type: "refresh_token" }),
    });
    expect(net.sent[0]?.body).toBe("grant_type=refresh_token");
    expect(net.sent[0]?.headers["content-type"]).toContain("application/x-www-form-urlencoded");
    await expect(fetch("https://down.example.com/", { redirect: "manual" })).rejects.toThrow(
      /REFUSED/,
    );
  });

  it("uses the plain fetch for other requests", async () => {
    const net = fakeNet({});
    const fetch = manualRedirectFetch({
      request: net.request,
      fetch: async () => new Response("plain"),
    });
    expect(await (await fetch("https://example.com/")).text()).toBe("plain");
    expect(net.sent).toHaveLength(0);
  });

  it("aborts the request when the signal fires", async () => {
    const net = fakeNet({});
    const fetch = manualRedirectFetch({ request: net.request, fetch: unused });
    const controller = new AbortController();
    const pending = fetch("https://slow.example.com/", {
      redirect: "manual",
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toBeDefined();
  });
});
