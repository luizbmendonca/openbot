import { createServer } from "node:http";
import { DIRECT_REDIRECT_PORT } from "../../../shared/connections";

/**
 * Ports for the own client's fixed redirect URL in tests.
 *
 * A port picked with listen(0) and then closed comes from the OS ephemeral range, so any other
 * listen(0) or outgoing socket (a fake server, a fetch, a parallel test file) may take it before the
 * sign-in listens on it. These ports sit below every common ephemeral range (Linux 32768+, macOS and
 * Windows 49152+), in a band of their own per Vitest worker, and are never reused within a file.
 */
const LOW = 20_000;
const BAND = 200;
const BANDS = 50;
let next = 0;

function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}

/** A fixed-style redirect port that nothing listens on now and no ephemeral socket will take. */
export async function testRedirectPort(): Promise<number> {
  const worker = Number(process.env.VITEST_POOL_ID ?? "1") || 1;
  const base = LOW + (worker % BANDS) * BAND;
  while (next < BAND) {
    const port = base + next;
    next += 1;
    if (port !== DIRECT_REDIRECT_PORT && (await canListen(port))) return port;
  }
  throw new Error("No free test redirect port left in this worker's band.");
}
