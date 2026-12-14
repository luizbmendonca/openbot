import { isNewerStateVersion } from "../shared/state-version";

/** Highest browser tabs file version this build reads and writes; listed in profile-compat.ts. */
export const BROWSER_STATE_VERSION = 1;

/** A tabs file from a newer Bastion is left alone: its tabs are not restored and never rewritten. */
export function isBrowserStateFromNewerVersion(parsed: unknown): boolean {
  return (
    typeof parsed === "object" &&
    parsed !== null &&
    isNewerStateVersion(Reflect.get(parsed, "version"), BROWSER_STATE_VERSION)
  );
}

const X_HOSTS = new Set(["x.com", "www.x.com"]);
export const X_LOGIN_URL = "https://x.com/i/jf/onboarding/web?mode=login";

export function xLoginUrlForLanding(value: string): string | null {
  const url = new URL(value);
  return X_HOSTS.has(url.hostname) && url.pathname === "/" ? X_LOGIN_URL : null;
}

export function persistentBrowserUrl(value: string): string {
  const url = new URL(value);
  if (X_HOSTS.has(url.hostname) && url.pathname === "/i/jf/onboarding/web") {
    url.search = "?mode=login";
    url.hash = "";
  }
  return url.toString();
}
