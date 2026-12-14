import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { app } from "electron";
import { createResearchReader } from "../src/main/research-browser";

const requests: string[] = [];
const cookiesSeen: string[] = [];

const server = createServer((request, response) => {
  const path = request.url ?? "/";
  requests.push(`${request.method} ${path}`);
  if (request.headers.cookie) cookiesSeen.push(request.headers.cookie);
  if (path === "/supplier-a") {
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "set-cookie": "tracker=1; Path=/",
    });
    response.end(`<!doctype html><title>Fornecedor A</title>
      <link rel="stylesheet" href="/style.css">
      <script src="/script.js"></script>
      <body><h1>Fornecedor A</h1><p>Preço: R$ 120 por caixa.</p>
      <img src="/pixel.png"><iframe src="/frame"></iframe>
      <script>document.body.append("SCRIPT-RAN")</script></body>`);
    return;
  }
  if (path === "/redirect") {
    response.writeHead(302, { location: "/redirect-target" });
    response.end();
    return;
  }
  if (path === "/redirect-target") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<title>Destino</title><p>Página depois do redirecionamento.</p>");
    return;
  }
  const hop = /^\/hop-(\d+)$/.exec(path);
  if (hop) {
    response.writeHead(302, { location: `/hop-${Number(hop[1]) + 1}` });
    response.end();
    return;
  }
  if (path === "/to-file") {
    response.writeHead(302, { location: "file:///etc/passwd" });
    response.end();
    return;
  }
  if (path.startsWith("/slow-")) {
    setTimeout(() => {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<p>Slow page ${path}.</p>`);
    }, 900);
    return;
  }
  if (path === "/missing") {
    response.writeHead(404, { "content-type": "text/html" });
    response.end("<p>not here</p>");
    return;
  }
  response.writeHead(200, { "content-type": "text/plain" });
  response.end("should never be requested");
});

// The reader destroys its hidden windows; that must not end the smoke run.
app.on("window-all-closed", () => undefined);

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  app.exit(1);
});

function check(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
  process.stdout.write(`ok - ${message}\n`);
}

async function rejects(task: Promise<unknown>): Promise<string> {
  try {
    await task;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("Expected the reader to refuse.");
}

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "openbot-research-reader-"));
  app.setPath("userData", join(root, "user-data"));
  const hardTimeout = setTimeout(() => {
    process.stderr.write("Research reader smoke test timed out.\n");
    app.exit(1);
  }, 40_000);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture did not start.");
    const origin = `http://127.0.0.1:${address.port}`;
    await app.whenReady();

    const researchRoot = join(app.getPath("userData"), "research");
    const reader = createResearchReader({ researchRoot, timeoutMs: 10_000 });
    const runId = "smoke-run";

    const page = await reader.readPage({ runId, url: `${origin}/supplier-a` });
    check(page.text.includes("Preço: R$ 120 por caixa."), "authorized page text is read");
    check(page.title === "Fornecedor A", "page title is returned");
    check(!page.text.includes("SCRIPT-RAN"), "page scripts do not run");

    const capture = await reader.capturePage({ runId, url: `${origin}/supplier-a` });
    const png = await readFile(capture.path);
    check(
      !relative(join(researchRoot, runId), capture.path).startsWith(".."),
      "capture is written under userData/research/<runId>",
    );
    check(png.subarray(1, 4).toString("ascii") === "PNG" && png.length > 100, "capture is a PNG");

    const second = await reader.readPage({ runId, url: `${origin}/supplier-a` });
    check(second.text.includes("R$ 120"), "page can be read again");
    check(cookiesSeen.length === 0, "no cookie is sent back after Set-Cookie");

    const redirected = await reader.readPage({ runId, url: `${origin}/redirect` });
    check(
      redirected.text.includes("Página depois do redirecionamento.") &&
        redirected.finalUrl === `${origin}/redirect-target`,
      "an http(s) redirect is followed and the final address is returned",
    );
    check(
      JSON.stringify(redirected.redirects) === JSON.stringify([`${origin}/redirect-target`]),
      "every redirect hop is reported",
    );
    const refusedHop = await rejects(
      reader.readPage({
        runId,
        url: `${origin}/redirect`,
        refuses: (hop) => hop === `${origin}/redirect-target`,
      }),
    );
    check(refusedHop.includes("revoked"), `a redirect to a refused address stops (${refusedHop})`);
    check(page.finalUrl === `${origin}/supplier-a`, "a page without redirect keeps its address");
    const loop = await rejects(reader.readPage({ runId, url: `${origin}/hop-1` }));
    check(
      requests.filter((line) => line.startsWith("GET /hop-")).length === 4,
      `at most three redirects are followed (${loop})`,
    );
    const toFile = await rejects(reader.readPage({ runId, url: `${origin}/to-file` }));
    check(toFile.length > 0, `a redirect to a non-HTTP address is refused (${toFile})`);
    const missing = await rejects(reader.readPage({ runId, url: `${origin}/missing` }));
    check(missing.includes("404"), "HTTP errors are reported");
    const scheme = await rejects(reader.readPage({ runId, url: "file:///etc/passwd" }));
    check(scheme.length > 0, "non-HTTP URLs are refused");
    const badRun = await rejects(reader.readPage({ runId: "../x", url: `${origin}/supplier-a` }));
    check(badRun.length > 0, "unsafe run ids are refused");

    // Each load is timed from its own start: two 0.9 s pages queued in one run both load
    // under a 1.5 s timeout, although the second waits for the first.
    const timed = createResearchReader({ researchRoot, timeoutMs: 1_500 });
    const [slowA, slowB] = await Promise.all([
      timed.readPage({ runId: "slow-run", url: `${origin}/slow-a` }),
      timed.readPage({ runId: "slow-run", url: `${origin}/slow-b` }),
    ]);
    check(
      slowA.text.includes("slow-a") && slowB.text.includes("slow-b"),
      "a queued load gets its full timeout",
    );
    const controller = new AbortController();
    const inFlight = rejects(
      timed.readPage({ runId: "cancel-run", url: `${origin}/slow-c`, signal: controller.signal }),
    );
    const queued = rejects(
      timed.readPage({ runId: "cancel-run", url: `${origin}/slow-d`, signal: controller.signal }),
    );
    setTimeout(() => controller.abort(), 100);
    const cancelled = await Promise.all([inFlight, queued]);
    check(
      cancelled.every((message) => message.includes("ended")) && !requests.includes("GET /slow-d"),
      `a cancelled run stops its in-flight load and never starts the queued one (${cancelled})`,
    );

    const forbidden = [
      "/style.css",
      "/script.js",
      "/pixel.png",
      "/frame",
      "/hop-5",
      "/favicon.ico",
    ];
    const leaked = requests.filter((line) => forbidden.some((path) => line.endsWith(` ${path}`)));
    check(leaked.length === 0, `no subresource or extra redirect was requested (${leaked})`);
    check(
      requests.every((line) => line.startsWith("GET ")),
      `only GET requests reached the server: ${requests.join(", ")}`,
    );
    process.stdout.write("Research reader smoke test passed.\n");
  } finally {
    clearTimeout(hardTimeout);
    server.close();
    await rm(root, { recursive: true, force: true });
  }
  app.exit(0);
}
