/**
 * The message of an error thrown by an IPC call, without the prefix Electron adds to errors from
 * the main process ("Error invoking remote method 'channel': Error: ").
 */
export function errorMessage(cause: unknown, fallback: string): string {
  const raw = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  const message = raw.replace(
    /^Error invoking remote method '[^']*':\s*(?:[A-Za-z]*Error:\s*)?/,
    "",
  );
  return message.trim() || fallback;
}
