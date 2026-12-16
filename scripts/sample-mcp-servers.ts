/**
 * Sample MCP servers for trying Bastion's direct connections by hand: `bun run sample:mcp`
 * (add `--lan` to also listen on this computer's local network address, and `--auto-approve` to
 * skip the consent page in an unattended run). Ctrl-C stops them.
 *
 * Every value (header values, client IDs and secrets) is generated at start and printed below;
 * all are synthetic and live only in memory. Each server offers read_document (reads a synthetic
 * document) and list_items, which agents can read through, plus a delete_item that is never real.
 *
 * Exercise, in Bastion's Connections, "Add a server" with each address printed:
 *  1. 7401 open: confirm, check the preview, connect; ask a Codex and a Claude agent to read a
 *     document through it.
 *  2. 7402 two headers: "Set up manually" → Headers, add X-Proxy-Client and X-Proxy-Token with
 *     their values. Then Edit the connection, change one value (restart this script for new
 *     values, or type a wrong one to see the headers step error), and save: it is re-tested.
 *  3. 7403 own client: Sign in with the Client ID and secret; copy the redirect URL Bastion shows
 *     (it must be http://127.0.0.1:27180/callback, registered here already); the browser shows a
 *     consent page with the requested scopes: Approve. Try pinning "documents:read".
 *  4. 7404 no metadata: Sign in with the public Client ID and type the provider
 *     http://127.0.0.1:7405.
 *  5. 7406 header + sign-in: Sign in, add header X-Proxy-Token, Client ID and secret.
 *  6. With --lan: type the http://<LAN address>:7402/mcp address: Bastion refuses headers, keys
 *     and sign-in over unencrypted http (nothing saved); 7401 over LAN connects with a warning.
 *  7. Check no value printed here appears in a conversation, then restart Bastion (keep this
 *     script running): every connection is still there and works.
 */

import { sampleTable, startSampleServers } from "../src/backend/connections/testing/sample-servers";
import { DIRECT_REDIRECT_URL } from "../src/shared/connections";

const lan = process.argv.includes("--lan");
const autoApprove = process.argv.includes("--auto-approve");

let set: Awaited<ReturnType<typeof startSampleServers>>;
try {
  set = await startSampleServers({ lan, autoApprove });
} catch (error) {
  const code = (error as { code?: string } | null)?.code;
  console.error(
    code === "EADDRINUSE"
      ? "A port from 7401 to 7406 is in use by another program (is the script already running?)."
      : `The sample servers did not start: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}

console.log("Sample MCP servers (synthetic values, in memory only). Ctrl-C stops them.\n");
console.log(sampleTable(set, DIRECT_REDIRECT_URL));

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  await set.close();
  console.log("Stopped.");
  process.exit(0);
};
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
