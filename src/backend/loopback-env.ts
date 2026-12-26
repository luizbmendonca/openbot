/**
 * The environment of a provider program that Bastion may give an address of its own on this
 * computer (its loopback MCP bridge). With `HTTP_PROXY` or `HTTPS_PROXY` set and nothing saying
 * otherwise, such a program sends even those calls through the proxy, with the bridge's secret in
 * them. `NO_PROXY` and `no_proxy` say otherwise; which of the two is read depends on the program.
 */

const LOOPBACK_HOSTS = ["127.0.0.1", "localhost"];

/** A copy of `environment` in which loopback addresses never go through a proxy. */
export function loopbackDirectEnv(
  environment: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(environment)) {
    if (typeof value === "string") env[key] = value;
  }
  // The name the person used is the only one some programs would have read: the other, once it is
  // there, must say the same. Windows takes any mix of cases for the same variable.
  const said = Object.keys(env).find((key) => /^no_proxy$/i.test(key) && env[key]?.trim());
  const other = said ? env[said] : undefined;
  const upper = env.NO_PROXY?.trim() ? env.NO_PROXY : other;
  const lower = env.no_proxy?.trim() ? env.no_proxy : other;
  env.NO_PROXY = withLoopback(upper);
  env.no_proxy = withLoopback(lower);
  return env;
}

/**
 * The person's list first, as they wrote it; `*` already keeps every address from the proxy. An
 * address is there only as a whole entry between commas: Codex splits at nothing else, so one that
 * is separated by spaces is added again, which does no harm to a program that does read it.
 */
function withLoopback(list = ""): string {
  if (list.trim() === "*") return list;
  const hosts = list
    .toLowerCase()
    .split(",")
    .map((entry) => entry.trim());
  const missing = LOOPBACK_HOSTS.filter((host) => !hosts.includes(host));
  if (missing.length === 0) return list;
  const kept = list.replace(/[\s,]+$/, "");
  return [...(kept ? [kept] : []), ...missing].join(",");
}
