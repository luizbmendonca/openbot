import type { DirectReference, McpConnection } from "./ipc";

/** The address or command line of a direct reference, as the person sees it. */
export function directAddress(reference: DirectReference): string {
  if (reference.transport === "stdio") return [reference.command, ...reference.args].join(" ");
  return reference.url;
}

/** Where a connection comes from, for lists: "Codex · server", or "Direct · address". */
export function connectionLabel(connection: Pick<McpConnection, "reference">): string {
  const reference = connection.reference;
  if (reference.kind === "direct") return `Direct · ${directAddress(reference)}`;
  return reference.app
    ? `Codex · ${reference.server} · only ${reference.app.name}`
    : `Codex · ${reference.server}`;
}
