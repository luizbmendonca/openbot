import type { DirectReference, McpConnection } from "./ipc";

/** The fixed loopback port of a sign-in with the person's own client: its URL never changes. */
export const DIRECT_REDIRECT_PORT = 27180;

/** The sign-in callback address on a port of this computer. */
export function directRedirectUrl(port: number): string {
  return `http://127.0.0.1:${port}/callback`;
}

/** The redirect URL the person registers in their own OAuth app. */
export const DIRECT_REDIRECT_URL = directRedirectUrl(DIRECT_REDIRECT_PORT);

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

/**
 * A local command as the person edits it again: its declared variable names (NAME=, never their
 * values) before the canonical command line, so editing keeps what the command reads.
 */
export function editableCommandText(command: { commandLine: string; envNames: string[] }): string {
  return [...command.envNames.map((name) => `${name}=`), command.commandLine].join(" ");
}
