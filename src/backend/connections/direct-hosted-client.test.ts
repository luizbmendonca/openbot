// @vitest-environment node

import { describe, expect, it } from "vitest";
import { BASTION_CLIENT_METADATA_URL, BASTION_HOSTED_CALLBACK_URL } from "../../shared/connections";
import {
  allowedAuthorizationParams,
  checkHostedClient,
  withAuthorizationParams,
} from "./direct-oauth";
import type { FetchFn } from "./direct-url";

const VALID = {
  client_id: BASTION_CLIENT_METADATA_URL,
  client_name: "Bastion",
  redirect_uris: [BASTION_HOSTED_CALLBACK_URL],
  token_endpoint_auth_method: "none",
};

function answering(status: number, body: string, seen: string[] = []): FetchFn {
  return async (input) => {
    seen.push(String(input));
    return new Response(body, { status, headers: { "content-type": "application/json" } });
  };
}

describe("checkHostedClient", () => {
  it("accepts the document only when it names itself and lists the hosted callback", async () => {
    const seen: string[] = [];
    await expect(checkHostedClient(answering(200, JSON.stringify(VALID), seen))).resolves.toBe(
      true,
    );
    expect(seen).toEqual([BASTION_CLIENT_METADATA_URL]);
    for (const body of [
      { ...VALID, client_id: "https://elsewhere.example.test/client.json" },
      { ...VALID, redirect_uris: ["http://127.0.0.1:27180/callback"] },
      { ...VALID, redirect_uris: BASTION_HOSTED_CALLBACK_URL },
    ]) {
      await expect(checkHostedClient(answering(200, JSON.stringify(body)))).resolves.toBe(false);
    }
  });

  it("is false when the page is missing, not JSON, unreachable or too slow", async () => {
    await expect(checkHostedClient(answering(404, "Not found"))).resolves.toBe(false);
    await expect(checkHostedClient(answering(200, "<!doctype html><p>Soon</p>"))).resolves.toBe(
      false,
    );
    await expect(
      checkHostedClient(async () => {
        throw new TypeError("fetch failed");
      }),
    ).resolves.toBe(false);
    const hanging: FetchFn = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const startedAt = Date.now();
    await expect(checkHostedClient(hanging, { timeoutMs: 50 })).resolves.toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });
});

describe("authorization request parameters", () => {
  it("adds only access_type and prompt, and never replaces one already present", () => {
    const url = new URL("https://accounts.example.test/authorize?client_id=c&prompt=login");
    const next = withAuthorizationParams(url, {
      access_type: "offline",
      prompt: "consent",
      redirect_uri: "https://evil.example.test/",
    });
    expect(next.searchParams.get("access_type")).toBe("offline");
    expect(next.searchParams.get("prompt")).toBe("login");
    expect(next.searchParams.getAll("redirect_uri")).toEqual([]);
    expect(url.searchParams.has("access_type")).toBe(false);
    expect(allowedAuthorizationParams({ access_type: "off&line" })).toBeNull();
    expect(allowedAuthorizationParams(null)).toBeNull();
  });
});
