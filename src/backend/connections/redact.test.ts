// @vitest-environment node

import { describe, expect, it } from "vitest";
import { findCredentialArgument, redactSecrets, redactText, SECRET_MASK } from "./redact";

describe("redact", () => {
  it("masks secret-looking values in free text", () => {
    const text = [
      "Authorization: Bearer abc.def.ghi",
      "key sk-TEST-0123456789abcdefABCDEF",
      "gh ghp_TEST0123456789abcdefghijkl",
      "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJURVNUIn0.c2lnbmF0dXJl",
      "token=TEST-plain-value",
      "url https://synthetic-user:TEST-pass@mcp.example.test/sse",
      "hex 0123456789abcdef0123456789abcdef01",
    ].join("\n");
    const masked = redactText(text);
    for (const secret of [
      "abc.def.ghi",
      "sk-TEST-0123456789abcdefABCDEF",
      "ghp_TEST0123456789abcdefghijkl",
      "eyJhbGciOiJIUzI1NiJ9",
      "TEST-plain-value",
      "TEST-pass",
      "0123456789abcdef0123456789abcdef01",
    ]) {
      expect(masked).not.toContain(secret);
    }
    expect(masked).toContain(SECRET_MASK);
  });

  it("keeps ordinary text, document ids and paths readable", () => {
    const text = "Read DOC-SYNTH-42 from /Users/synthetic/Documents/onboarding-guide.md via docs";
    expect(redactText(text)).toBe(text);
  });

  it("masks values under secret keys anywhere in a structure", () => {
    const value = {
      name: "docs",
      headers: { "X-Api-Key": "TEST-header" },
      env: { DOCS_TOKEN: "TEST-env" },
      nested: [{ apiKey: "TEST-key", password: "TEST-password", note: "Bearer TEST-bearer-1" }],
      count: 3,
    };
    const masked = redactSecrets(value);
    expect(masked).toEqual({
      name: "docs",
      headers: SECRET_MASK,
      env: SECRET_MASK,
      nested: [{ apiKey: SECRET_MASK, password: SECRET_MASK, note: `Bearer ${SECRET_MASK}` }],
      count: 3,
    });
    expect(JSON.stringify(masked)).not.toContain("TEST-");
    expect(value.headers["X-Api-Key"]).toBe("TEST-header");
  });
});

describe("findCredentialArgument", () => {
  it("leaves functional argument keys alone", () => {
    expect(
      findCredentialArgument({
        pageId: "0123456789abcdef0123456789abcdef",
        maxTokens: 5,
        environment: "staging",
        tokenizer: "cl100k",
        filter: { query: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefgh" },
      }),
    ).toBeNull();
  });

  it("finds credential-named keys at any depth", () => {
    expect(findCredentialArgument({ api_key: "sk-TEST-0000000000000000" })).toBe("api_key");
    expect(findCredentialArgument({ apiKey: "x" })).toBe("apiKey");
    expect(findCredentialArgument({ auth: { access_token: "x" } })).toBe("auth.access_token");
    expect(findCredentialArgument({ headers: [{ Authorization: "x" }] })).toBe(
      "headers.0.Authorization",
    );
    for (const key of ["token", "password", "cookie", "secret", "bearer", "X-Api-Key"]) {
      expect(findCredentialArgument({ [key]: "x" })).toBe(key);
    }
  });

  it("finds credential-looking values but not plain hex or alphanumeric ids", () => {
    expect(findCredentialArgument({ q: "Bearer TEST-value" })).toBe("q");
    expect(findCredentialArgument({ ids: ["ok", "sk-TEST-0000000000000000"] })).toBe("ids.1");
    expect(findCredentialArgument({ a: { b: "ghs_TEST0123456789abcdefgh" } })).toBe("a.b");
    expect(
      findCredentialArgument({ t: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJURVNUIn0.c2lnbmF0dXJl" }),
    ).toBe("t");
    expect(
      findCredentialArgument({
        pageId: "0123456789abcdef0123456789abcdef",
        id: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefgh",
        q: "sk-short",
      }),
    ).toBeNull();
  });
});
