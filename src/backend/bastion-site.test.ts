// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  BASTION_CLIENT_METADATA_URL,
  BASTION_HOSTED_CALLBACK_URL,
  BASTION_SITE_ORIGIN,
  DIRECT_REDIRECT_PORT,
  directRedirectUrl,
} from "../shared/connections";

const site = (path: string) => readFileSync(new URL(`../../site/${path}`, import.meta.url), "utf8");

function inline(html: string, tag: "script" | "style"): string {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(html);
  if (!match) throw new Error(`No inline <${tag}>.`);
  return match[1];
}

function cspHash(source: string): string {
  return `'sha256-${createHash("sha256").update(source).digest("base64")}'`;
}

function csp(html: string): string {
  const match = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html);
  if (!match) throw new Error("No Content-Security-Policy meta.");
  return match[1];
}

/** Runs the callback page's script against a fake page at the given query string. */
function runCallback(search: string) {
  const link = { href: "" };
  const replace = vi.fn();
  const script = inline(site("oauth/callback.html"), "script");
  new Function("window", "document", script)(
    { location: { search, replace } },
    { getElementById: (id: string) => (id === "return" ? link : null) },
  );
  return { link, replace };
}

describe("bastion.oddworks.space", () => {
  it("publishes a client metadata document whose client_id is its own URL", () => {
    const metadata = JSON.parse(site("oauth/client-metadata.json"));
    expect(BASTION_CLIENT_METADATA_URL).toBe(
      "https://bastion.oddworks.space/oauth/client-metadata.json",
    );
    expect(metadata.client_id).toBe(BASTION_CLIENT_METADATA_URL);
    expect(metadata.client_name).toBe("Bastion");
    expect(metadata.client_uri).toBe(`${BASTION_SITE_ORIGIN}/`);
    expect(metadata.logo_uri).toBe(`${BASTION_SITE_ORIGIN}/logo.png`);
    expect(metadata.redirect_uris).toEqual([BASTION_HOSTED_CALLBACK_URL]);
    expect(metadata.grant_types).toEqual(["authorization_code", "refresh_token"]);
    expect(metadata.response_types).toEqual(["code"]);
    expect(metadata.token_endpoint_auth_method).toBe("none");
    expect(Object.keys(metadata).some((key) => /secret|jwks/.test(key))).toBe(false);
    expect(readFileSync(new URL("../../site/logo.png", import.meta.url)).length).toBeGreaterThan(0);
  });

  it("serves the hosted callback at the extensionless path GitHub Pages maps to callback.html", () => {
    expect(BASTION_HOSTED_CALLBACK_URL).toBe("https://bastion.oddworks.space/oauth/callback");
    expect(site("oauth/callback.html")).toContain("<title>Returning to Bastion</title>");
  });

  it("forwards the whole answer to the loopback callback on this computer", () => {
    const loopback = directRedirectUrl(DIRECT_REDIRECT_PORT);
    expect(loopback).toBe("http://127.0.0.1:27180/callback");

    const signIn = runCallback("?code=abc&state=xyz");
    expect(signIn.replace).toHaveBeenCalledWith(`${loopback}?code=abc&state=xyz`);
    expect(signIn.link.href).toBe(`${loopback}?code=abc&state=xyz`);

    const refused = runCallback("?error=access_denied&error_description=No&state=xyz");
    expect(refused.replace).toHaveBeenCalledWith(
      `${loopback}?error=access_denied&error_description=No&state=xyz`,
    );

    const empty = runCallback("");
    expect(empty.replace).not.toHaveBeenCalled();
  });

  it("keeps the callback page self-contained under a strict policy", () => {
    const html = site("oauth/callback.html");
    const policy = csp(html);
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain(`script-src ${cspHash(inline(html, "script"))}`);
    expect(policy).toContain(`style-src ${cspHash(inline(html, "style"))}`);
    expect(html).not.toMatch(/<script[^>]*\ssrc=/);
    expect(html).toContain('<meta name="referrer" content="no-referrer">');
    expect(html).toContain(">Return to Bastion</a>");
    expect(html).toMatch(/works once, and only on the computer that started the sign-in/);
    // The only place the page sends anything is the loopback callback.
    const urls = html.match(/https?:\/\/[^\s"'`<>)$]+/g) ?? [];
    expect(new Set(urls)).toEqual(new Set([directRedirectUrl(DIRECT_REDIRECT_PORT)]));
  });

  it("describes Bastion as a client, with IndieAuth markup", () => {
    const html = site("index.html");
    expect(csp(html)).toContain(`style-src ${cspHash(inline(html, "style"))}`);
    expect(html).not.toContain("<script");
    expect(html).toContain(`<link rel="redirect_uri" href="${BASTION_HOSTED_CALLBACK_URL}">`);
    expect(html).toContain('class="h-app"');
    expect(html).toMatch(/class="p-name u-url" href="https:\/\/bastion\.oddworks\.space\/"/);
    expect(html).toContain('class="u-logo" src="/logo.png"');
    expect(html).toContain("https://github.com/luizbmendonca/openbot");
    expect(html).toContain("PRIVACY.md");
  });

  it("names the same host in CNAME", () => {
    expect(site("CNAME").trim()).toBe(new URL(BASTION_SITE_ORIGIN).host);
  });
});
