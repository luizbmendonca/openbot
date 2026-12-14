// End-to-end check of delegated research in the real built Bastion app.
//
//   bun run build && bun run test:research-e2e
//
// It launches out/main through Electron with a fresh userData folder, a scripted stand-in for
// `codex app-server` (scripts/e2e/fake-codex.cjs) and a local HTTP server with four fictitious
// supplier pages, then plays the owner's scenario in the visible UI: ask for a comparison, check
// the route, the single result card, sources, quotes, the contradiction and the invented quote;
// open the child session; revoke a page and ask again; cancel a run whose child answers late;
// kill the app during a run and relaunch it; approve, from the conversation itself, a page the
// child asks for mid-run.
//
// Needs Playwright (`npm i -g playwright` or a local install). On a headless Linux host the
// script re-runs itself under `xvfb-run`. As root, Electron runs as `nobody` (its renderer does
// not start as root). Screenshots go to OPENBOT_E2E_SCREENSHOTS, else
// /mnt/project-files/pesquisa-delegada when it exists, else the temporary folder.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  chownSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// --- Minimal Playwright surface used here (Playwright is not a project dependency). ---
interface Locator {
  click(options?: { timeout?: number }): Promise<void>;
  count(): Promise<number>;
  first(): Locator;
  nth(index: number): Locator;
  filter(options: { hasText?: string | RegExp; has?: Locator }): Locator;
  getByRole(role: string, options?: { name?: string | RegExp; exact?: boolean }): Locator;
  getByTestId(id: string): Locator;
  getByText(text: string | RegExp, options?: { exact?: boolean }): Locator;
  locator(selector: string): Locator;
  innerText(): Promise<string>;
  isVisible(): Promise<boolean>;
  scrollIntoViewIfNeeded(): Promise<void>;
  selectOption(value: string): Promise<unknown>;
  waitFor(options?: { state?: string; timeout?: number }): Promise<void>;
  evaluate(fn: (element: HTMLElement) => void): Promise<void>;
}
interface Page extends Locator {
  evaluate<T, A = unknown>(fn: (arg: A) => T | Promise<T>, arg?: A): Promise<T>;
  keyboard: { type(text: string): Promise<void>; press(key: string): Promise<void> };
  screenshot(options: { path: string; fullPage?: boolean }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
}
interface ElectronApplication {
  firstWindow(): Promise<Page>;
  close(): Promise<void>;
  evaluate(fn: (electron: typeof import("electron")) => void): Promise<void>;
  process(): import("node:child_process").ChildProcess;
}
interface ElectronLauncher {
  launch(options: {
    executablePath: string;
    args: string[];
    env: Record<string, string>;
    timeout?: number;
  }): Promise<ElectronApplication>;
}

// The parts of the app's state read through window.openbot for checks.
interface RunView {
  id: string;
  status: string;
  route: string;
  childThreadId: string | null;
  childTurnId: string | null;
  deliveredMessageId: string | null;
  pages: Array<{ url: string; state: string; capturePath?: string }>;
  findings: Array<{ claim: string; url: string; quote: string; verified: boolean }>;
  pending: string[];
  transcript: Array<{ kind: string; text: string }>;
}
interface BoardView {
  runs: RunView[];
  revocations: Record<string, string[]>;
}
interface OpenbotWindow {
  openbot: {
    research: { board(): Promise<BoardView> };
    agent: { listBots(): Promise<Array<{ id: string; name: string }>> };
  };
}

const scriptsRoot = dirname(fileURLToPath(import.meta.url));
const projectRoot = dirname(scriptsRoot);
const isRoot = process.getuid?.() === 0;
const NOBODY = 65534;

if (process.platform === "linux" && !process.env.DISPLAY && !process.env.OPENBOT_E2E_IN_XVFB) {
  const result = spawnSync(
    "xvfb-run",
    [
      "-a",
      "-s",
      "-ac -screen 0 1440x900x24",
      process.execPath,
      ...process.execArgv,
      fileURLToPath(import.meta.url),
    ],
    { stdio: "inherit", env: { ...process.env, OPENBOT_E2E_IN_XVFB: "1" } },
  );
  if (result.error) {
    process.stderr.write(`Could not start xvfb-run: ${result.error.message}\n`);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}

const electron = loadPlaywright()._electron;
const failures: string[] = [];
const results: string[] = [];

function loadPlaywright(): { _electron: ElectronLauncher } {
  const require = createRequire(import.meta.url);
  try {
    return require("playwright");
  } catch {
    const globalRoot = spawnSync("npm", ["root", "-g"], { encoding: "utf8" }).stdout?.trim();
    if (globalRoot) {
      try {
        return createRequire(join(globalRoot, "noop.js"))("playwright");
      } catch {
        // Reported below.
      }
    }
  }
  process.stderr.write("Playwright is required: npm i -g playwright (or a local install).\n");
  process.exit(1);
}

function check(condition: unknown, message: string): void {
  if (!condition) throw new Error(`FAILED: ${message}`);
  results.push(`ok - ${message}`);
  process.stdout.write(`ok - ${message}\n`);
}

async function waitUntil<T>(
  label: string,
  probe: () => Promise<T | undefined | null | false>,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${label}${last ? ` (${String(last)})` : ""}`);
}

// --- Fixture server: four fictitious supplier pages; every request is logged. ---
const fixtures: Record<string, string> = {};
for (const name of ["fornecedor-a", "fornecedor-b", "fornecedor-c", "fornecedor-d"]) {
  fixtures[`/${name}`] = readFileSync(join(scriptsRoot, "e2e", "fixtures", `${name}.html`), "utf8");
}
const requestLog: string[] = [];
const server = createServer((request, response) => {
  const path = request.url ?? "/";
  requestLog.push(`${request.method} ${path}`);
  const body = fixtures[path];
  if (body === undefined) {
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
    return;
  }
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(body);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("Fixture server did not start.");
const origin = `http://127.0.0.1:${address.port}`;
const PAGE_A = `${origin}/fornecedor-a`;
const PAGE_B = `${origin}/fornecedor-b`;
const PAGE_C = `${origin}/fornecedor-c`;
const PAGE_D = `${origin}/fornecedor-d`;
const fetchesOf = (url: string) =>
  requestLog.filter((line) => line === `GET ${new URL(url).pathname}`).length;

// --- Temporary folders: userData, HOME and the fake's control file. ---
const root = mkdtempSync(join(tmpdir(), "bastion-research-e2e-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const controlPath = join(root, "control.json");
const codexLog = join(root, "codex.jsonl");
mkdirSync(userData);
mkdirSync(home);
// Skips the provider choice screen: the app's own setup record, Codex chosen.
writeFileSync(
  join(userData, "openbot-setup-v2.json"),
  `${JSON.stringify({ version: 2, preferredProvider: "codex", completedAt: new Date().toISOString() })}\n`,
);
setChild("script");
writeFileSync(codexLog, "");
if (isRoot) {
  chmodSync(root, 0o755);
  for (const path of [
    userData,
    home,
    controlPath,
    codexLog,
    join(userData, "openbot-setup-v2.json"),
  ]) {
    chownSync(path, NOBODY, NOBODY);
  }
}

const screenshotDir = (() => {
  const configured = process.env.OPENBOT_E2E_SCREENSHOTS;
  const target =
    configured ||
    (existsSync("/mnt/project-files") ? "/mnt/project-files/pesquisa-delegada" : null);
  if (target) {
    try {
      mkdirSync(target, { recursive: true });
      return target;
    } catch {
      // Falls back to the temporary folder.
    }
  }
  const fallback = join(tmpdir(), "bastion-research-e2e-screenshots");
  mkdirSync(fallback, { recursive: true });
  return fallback;
})();
const screenshots: string[] = [];

function setChild(mode: "script" | "hold" | "request"): void {
  writeFileSync(controlPath, JSON.stringify({ child: mode }));
  if (isRoot) chownSync(controlPath, NOBODY, NOBODY);
}

function electronExecutable(): string {
  const electronRoot = join(projectRoot, "node_modules", "electron");
  const binary = join(electronRoot, "dist", readFileSync(join(electronRoot, "path.txt"), "utf8"));
  if (!isRoot) return binary;
  // Chromium's renderer does not start as root here: run the app as nobody.
  const wrapper = join(root, "electron-as-nobody.sh");
  writeFileSync(
    wrapper,
    `#!/bin/sh\nexec setpriv --reuid=${NOBODY} --regid=${NOBODY} --clear-groups -- "${binary}" "$@"\n`,
    { mode: 0o755 },
  );
  return wrapper;
}

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  Object.assign(env, {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XAUTHORITY: "",
    NODE_EXTRA_CA_CERTS: "",
    OPENBOT_USER_DATA_DIR: userData,
    OPENBOT_CODEX_PATH: join(scriptsRoot, "e2e", "fake-codex.cjs"),
    OPENBOT_CLAUDE_PATH: join(root, "no-claude-cli"),
    OPENBOT_E2E_ORIGIN: origin,
    OPENBOT_E2E_CONTROL: controlPath,
    OPENBOT_E2E_CODEX_LOG: codexLog,
  });
  const args = [projectRoot, `--user-data-dir=${userData}`];
  if (isRoot || process.platform === "linux") args.push("--no-sandbox");
  const app = await electron.launch({
    executablePath: electronExecutable(),
    args,
    env,
    timeout: 60_000,
  });
  const page = await app.firstWindow();
  // A larger window than the default so a screenshot holds the reply and the card's header.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900));
  await page.getByRole("button", { name: "Open account menu" }).waitFor({ timeout: 30_000 });
  return { app, page };
}

async function board(page: Page): Promise<BoardView> {
  return page.evaluate(() => (window as unknown as OpenbotWindow).openbot.research.board());
}

async function shot(page: Page, name: string): Promise<void> {
  const path = join(screenshotDir, name);
  await page.screenshot({ path });
  screenshots.push(path);
  process.stdout.write(`screenshot ${path}\n`);
}

async function sendMessage(page: Page, botName: string, text: string): Promise<void> {
  const composer = page.getByRole("textbox", { name: `Message ${botName}` });
  await composer.click();
  await page.keyboard.type(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

async function openResearchPanel(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Open account menu" }).click();
  await page.getByRole("menuitem", { name: "Research" }).click();
  const dialog = page.getByRole("dialog", { name: "Research" });
  await dialog.waitFor();
  return dialog;
}

async function closeResearchPanel(page: Page): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "Research" });
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
}

function cards(page: Page): Locator {
  return page.getByRole("article", { name: "Research result" });
}

function cardFor(page: Page, runId: string): Locator {
  return page.locator(`[data-testid="research-result-card"][data-run-id="${runId}"]`);
}

function runRow(dialog: Locator, runId: string): Locator {
  return dialog.locator(`[data-testid="research-run"][data-research-run="${runId}"]`);
}

async function newRun(page: Page, known: Set<string>, label: string): Promise<RunView> {
  const run = await waitUntil(label, async () =>
    (await board(page)).runs.find((candidate) => !known.has(candidate.id)),
  );
  known.add(run.id);
  return run;
}

async function runById(page: Page, runId: string): Promise<RunView | undefined> {
  return (await board(page)).runs.find((run) => run.id === runId);
}

const COMPARE = (urls: string[]) => `Compare these suppliers: ${urls.join(" ")}`;
const knownRuns = new Set<string>();
let app: ElectronApplication | null = null;

try {
  // --- 1-3: ask for the comparison and read the result. ---
  let launched = await launch();
  app = launched.app;
  let page = launched.page;

  await page.getByRole("option", { name: "Create new agent" }).click();
  await page.getByRole("button", { name: /^Onboarding model/ }).click();
  await page
    .getByRole("dialog", { name: "Choose agent model" })
    .getByRole("option", { name: /^Luna/ })
    .click();
  await page.getByText("Research & writing", { exact: true }).click();
  const bot = await waitUntil("the test agent", async () => {
    const bots = await page.evaluate(() =>
      (window as unknown as OpenbotWindow).openbot.agent.listBots(),
    );
    return bots.length === 1 ? bots[0] : undefined;
  });
  // The onboarding message gets its "Ok." before the research request goes out.
  await page.getByText("Ok.", { exact: true }).first().waitFor({ timeout: 20_000 });

  await sendMessage(page, bot.name, COMPARE([PAGE_A, PAGE_B, PAGE_C]));
  const first = await newRun(page, knownRuns, "the first research run");
  await cardFor(page, first.id).waitFor({ timeout: 30_000 });
  const firstRun = (await runById(page, first.id)) as RunView;

  const routeMessage = page.getByText(/Route I chose: temporary helper \(ephemeral\) — because/);
  check(await routeMessage.first().isVisible(), "the agent's chosen route is visible in its reply");
  const card = cardFor(page, first.id);
  check(
    (await card.getByTestId("research-route").innerText()).includes(
      "Route: temporary helper — because three independent supplier pages",
    ),
    "the result card shows the route and its reason",
  );
  check((await cards(page).count()) === 1, "exactly one research result card in the conversation");
  check(firstRun.route === "ephemeral" && firstRun.childThreadId, "the run used a child session");
  check(
    (await card.getByTestId("research-status").innerText()).trim() === "partial" &&
      firstRun.status === "partial",
    "status is partial (an invented quote stays pending)",
  );
  const findings = card.getByTestId("research-finding");
  check((await findings.count()) === 4, "four findings are listed");
  for (const [url, quote] of [
    [PAGE_A, "A caixa modelo CX-40 custa R$ 4,80 por unidade"],
    [PAGE_B, "A caixa modelo CX-40 sai por R$ 3,90 a unidade"],
    [PAGE_C, "A mesma caixa modelo CX-40 sai por R$ 5,10 a unidade"],
  ] as const) {
    const item = findings.filter({ hasText: quote });
    const text = await item.first().innerText();
    check(
      text.includes(`Source: ${url}`) && !text.includes("not supported"),
      `verified finding shows its source and quote (${new URL(url).pathname})`,
    );
  }
  const invented = findings.filter({ hasText: "Frete grátis para qualquer pedido" });
  check(
    (await invented.getByTestId("research-unsupported").count()) === 1,
    "the invented quote is marked not supported",
  );
  const pendingText = await card.getByRole("region", { name: "Pending" }).innerText();
  check(
    pendingText.includes("Finding without a verified quote: Gama ships for free on any order"),
    "the invented quote is listed under Pending",
  );
  const contradiction = await card.getByRole("region", { name: "Contradictions" }).innerText();
  check(
    contradiction.includes("Price of the CX-40 box") &&
      contradiction.includes(`Source: ${PAGE_B}`) &&
      contradiction.includes(`Source: ${PAGE_C}`),
    "the contradiction shows both sources (B and C)",
  );
  const capture = firstRun.pages.find((item) => item.url === PAGE_A)?.capturePath;
  check(
    capture && existsSync(capture) && statSync(capture).size > 100,
    "the capture of page A exists on disk",
  );
  check(
    (await card.getByRole("button", { name: `Open capture of ${PAGE_A}` }).count()) > 0,
    "the card offers the capture of page A",
  );
  // The person's message on top: the route reply and the card header follow below it.
  await page
    .getByText(/^Compare these suppliers:/)
    .first()
    .evaluate((element) => element.scrollIntoView({ block: "start" }));
  await page.waitForTimeout(300);
  await shot(page, "01-rota-e-resultado-com-fontes.png");

  // Child session in the panel.
  await card.getByRole("button", { name: "Open research" }).click();
  let dialog = page.getByRole("dialog", { name: "Research" });
  await dialog.waitFor();
  const row = runRow(dialog, first.id);
  const transcript = row.getByTestId("research-transcript");
  if (!(await transcript.isVisible())) {
    await row.getByRole("button", { name: /^Child session of / }).click();
  }
  const transcriptText = await transcript.innerText();
  check(
    transcriptText.includes("read_page") &&
      transcriptText.includes("capture_page") &&
      transcriptText.includes("Reading the three authorized supplier pages"),
    "the child session transcript opens in the panel",
  );
  await transcript.scrollIntoViewIfNeeded();
  await shot(page, "02-sessao-filha-no-painel.png");

  // --- 4: revoke B, then ask again. ---
  await row.getByRole("button", { name: `Revoke ${PAGE_B}` }).click();
  await waitUntil("B revoked", async () =>
    (await board(page)).revocations[bot.id]?.includes(PAGE_B),
  );
  await closeResearchPanel(page);
  const betaFinding = cardFor(page, first.id)
    .getByTestId("research-finding")
    .filter({ hasText: "A caixa modelo CX-40 sai por R$ 3,90 a unidade" });
  await betaFinding.getByTestId("research-unsupported").waitFor({ timeout: 10_000 });
  check(true, "after revoking B, its finding shows not supported");
  await betaFinding.scrollIntoViewIfNeeded();
  await shot(page, "03-pagina-b-revogada-nao-sustentado.png");

  const bFetchesBefore = fetchesOf(PAGE_B);
  const aFetchesBefore = fetchesOf(PAGE_A);
  await sendMessage(page, bot.name, COMPARE([PAGE_A, PAGE_B, PAGE_C]));
  const second = await newRun(page, knownRuns, "the second research run");
  await cardFor(page, second.id).waitFor({ timeout: 30_000 });
  const secondRun = (await runById(page, second.id)) as RunView;
  check(
    secondRun.pages.find((item) => item.url === PAGE_B)?.state === "pending_approval",
    "in the new run B waits for approval instead of being authorized",
  );
  const secondPending = await cardFor(page, second.id)
    .getByRole("region", { name: "Pending" })
    .innerText();
  check(
    secondPending.includes(`Page waiting for approval: ${PAGE_B}`) &&
      secondPending.includes("Finding without a verified quote: Beta sells the CX-40 box"),
    "B's finding moved to Pending in the new result",
  );
  check(
    fetchesOf(PAGE_B) === bFetchesBefore && fetchesOf(PAGE_A) > aFetchesBefore,
    `B was not fetched in the second run (B requests ${bFetchesBefore} -> ${fetchesOf(PAGE_B)})`,
  );
  check((await cards(page).count()) === 2, "one new result card for the second run");
  await cardFor(page, second.id).scrollIntoViewIfNeeded();
  await shot(page, "04-nova-pesquisa-b-pendente.png");

  // --- 5: cancel a run whose child is stalled and answers late. ---
  setChild("hold");
  await sendMessage(page, bot.name, COMPARE([PAGE_A, PAGE_C]));
  const third = await newRun(page, knownRuns, "the cancelled research run");
  await waitUntil("the stalled child to read page A", async () => {
    const run = await runById(page, third.id);
    return (
      run?.status === "running" &&
      run.childTurnId &&
      run.transcript.some((entry) => entry.text.includes("read_page"))
    );
  });
  dialog = await openResearchPanel(page);
  await runRow(dialog, third.id)
    .getByRole("button", { name: /^Cancel research / })
    .click();
  await waitUntil("the late submit to be answered", async () =>
    readFileSync(codexLog, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { id?: unknown; method?: string; result?: unknown })
      .find((message) => String(message.id).startsWith("late-submit-") && !message.method),
  );
  await page.waitForTimeout(5_000);
  const cancelled = (await runById(page, third.id)) as RunView;
  const lateAnswer = readFileSync(codexLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { id?: unknown; method?: string; result?: unknown })
    .find((message) => String(message.id).startsWith("late-submit-") && !message.method);
  check(
    JSON.stringify(lateAnswer?.result).includes("no longer active"),
    "the child's late submit is refused",
  );
  check(
    cancelled.status === "cancelled" && cancelled.deliveredMessageId === null,
    "the run is cancelled and delivered nothing",
  );
  check(
    (await runRow(dialog, third.id).getByTestId("research-status").innerText()).trim() ===
      "cancelled",
    "the panel shows the run as cancelled",
  );
  await shot(page, "05-pesquisa-cancelada.png");
  await closeResearchPanel(page);
  check(
    (await cards(page).count()) === 2 && (await cardFor(page, third.id).count()) === 0,
    "no result card arrived within 5 s after cancelling",
  );

  // --- 6: kill the app during a run, then relaunch with the same userData. ---
  await sendMessage(page, bot.name, COMPARE([PAGE_A, PAGE_C]));
  const fourth = await newRun(page, knownRuns, "the run interrupted by the restart");
  await waitUntil("the fourth child to start", async () => {
    const run = await runById(page, fourth.id);
    return run?.status === "running" && run.childTurnId;
  });
  const killed = app.process();
  const exited = new Promise((resolve) => killed.once("exit", resolve));
  killed.kill("SIGKILL");
  await exited;
  app = null;
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  setChild("script");

  launched = await launch();
  app = launched.app;
  page = launched.page;
  await page.getByText(bot.name, { exact: true }).first().click();
  await cardFor(page, first.id).waitFor({ timeout: 20_000 });
  const afterRestart = await board(page);
  const interrupted = afterRestart.runs.find((run) => run.id === fourth.id);
  check(
    interrupted?.status === "interrupted" && interrupted.deliveredMessageId === null,
    "the run killed mid-way is interrupted and delivered nothing",
  );
  await page.waitForTimeout(3_000);
  check(
    (await cards(page).count()) === 2 && (await cardFor(page, fourth.id).count()) === 0,
    "no result card was added after the relaunch",
  );
  const kept = afterRestart.runs.find((run) => run.id === first.id);
  check(
    afterRestart.runs.length === 4 &&
      kept?.findings.filter((finding) => finding.verified).length === 3 &&
      kept.pages.find((item) => item.url === PAGE_A)?.capturePath,
    "earlier runs, sources, quotes and the capture are still there",
  );
  check(afterRestart.revocations[bot.id]?.includes(PAGE_B), "B's revocation survived the restart");
  check(
    (await cardFor(page, first.id)
      .getByTestId("research-finding")
      .filter({ hasText: "A caixa modelo CX-40 sai por R$ 3,90 a unidade" })
      .getByTestId("research-unsupported")
      .count()) === 1,
    "after the restart B's old finding is still not supported",
  );
  dialog = await openResearchPanel(page);
  check(
    (await runRow(dialog, fourth.id).getByTestId("research-status").innerText()).trim() ===
      "interrupted",
    "the panel shows the killed run as interrupted",
  );
  check(
    (await dialog.getByTestId("research-run").count()) === 4,
    "the panel still lists all four runs",
  );
  await shot(page, "06-reinicio-interrompida-dados-mantidos.png");
  await closeResearchPanel(page);

  // --- 7: the child asks for a fourth page mid-run; the person approves it in the conversation. ---
  setChild("request");
  await sendMessage(page, bot.name, COMPARE([PAGE_A]));
  const fifth = await newRun(page, knownRuns, "the run that asks for page D");
  const notice = page.getByRole("region", { name: "Research approval" });
  await notice.waitFor({ timeout: 20_000 });
  const asking = (await runById(page, fifth.id)) as RunView;
  const noticeText = await notice.innerText();
  check(
    asking.status === "running" &&
      asking.pages.some((item) => item.url === PAGE_D && item.state === "pending_approval") &&
      noticeText.includes(PAGE_D) &&
      noticeText.includes("Reason: Delta is a fourth supplier of the same CX-40 box"),
    "the conversation shows the child's request for page D with its reason",
  );
  check(fetchesOf(PAGE_D) === 0, "page D is not fetched before the person approves it");
  check(
    (await notice.getByRole("button", { name: "Open research" }).count()) === 1,
    "the notice offers Open research",
  );
  await notice.scrollIntoViewIfNeeded();
  await shot(page, "07-aprovacao-na-conversa.png");
  const turnBeforeApproval = asking.childTurnId;
  await notice.getByRole("button", { name: `Approve ${PAGE_D}` }).click();
  await notice.waitFor({ state: "hidden", timeout: 10_000 });
  check(true, "the notice goes away once the page is approved");
  await cardFor(page, fifth.id).waitFor({ timeout: 30_000 });
  const approved = (await runById(page, fifth.id)) as RunView;
  check(
    approved.status === "completed" &&
      approved.childTurnId === turnBeforeApproval &&
      approved.pages.find((item) => item.url === PAGE_D)?.state === "authorized" &&
      fetchesOf(PAGE_D) > 0,
    "the child read page D in the same turn after the approval",
  );
  const deltaFinding = cardFor(page, fifth.id)
    .getByTestId("research-finding")
    .filter({ hasText: "A caixa modelo CX-40 custa R$ 4,20 por unidade na Delta" });
  const deltaText = await deltaFinding.first().innerText();
  check(
    deltaText.includes(`Source: ${PAGE_D}`) && !deltaText.includes("not supported"),
    "the result cites page D with a verified quote",
  );
  setChild("script");
} catch (error) {
  failures.push(error instanceof Error ? (error.stack ?? error.message) : String(error));
} finally {
  if (app) {
    const appProcess = app.process();
    try {
      const page = await app.firstWindow();
      await page.screenshot({ path: join(root, "failure.png") }).catch(() => undefined);
    } catch {
      // The window may be gone.
    }
    await Promise.race([
      app.close().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 10_000)),
    ]);
    if (appProcess.exitCode === null && appProcess.signalCode === null) appProcess.kill("SIGKILL");
  }
  server.close();
}

process.stdout.write(`\nFixture requests: ${requestLog.join(", ")}\n`);
if (failures.length) {
  process.stderr.write(`\n${failures.join("\n")}\n`);
  process.stderr.write(`Temporary files kept in ${root}\n`);
  process.exit(1);
}
// Screenshots may land on a network mount: confirm they are still there before reporting.
await new Promise((resolve) => setTimeout(resolve, 10_000));
const missing = screenshots.filter((path) => !existsSync(path));
if (missing.length) {
  process.stderr.write(`Screenshots missing: ${missing.join(", ")}\n`);
  process.exit(1);
}
process.stdout.write(
  `\n${results.length} checks passed. Screenshots in ${screenshotDir}: ${readdirSync(screenshotDir)
    .filter((name) => /^0\d-.*\.png$/.test(name))
    .join(", ")}\n`,
);
rmSync(root, { recursive: true, force: true });
