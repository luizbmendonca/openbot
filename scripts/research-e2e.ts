// End-to-end check of delegated research in the real built Bastion app.
//
//   bun run build && bun run test:research-e2e
//
// It launches out/main through Electron with a fresh userData folder, a scripted stand-in for
// `codex app-server` (scripts/e2e/fake-codex.cjs) and a local HTTP server with four fictitious
// supplier pages, then plays the owner's scenario in the visible UI: ask for a comparison and
// check the route; follow the child session in the agent's Subagents sidebar while it runs (its
// chat, tool steps, the browser step) and once it is done; read the single result card with its
// sources, quotes, the contradiction, the invented quote and page D, which the child found through
// a link and cited without reading (the app reads it on submit); revoke a page from the child pane
// and ask again; cancel a run whose child answers late; kill the app during a run and relaunch
// it. Nothing asks the person for an approval.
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
  last(): Locator;
  nth(index: number): Locator;
  filter(options: { hasText?: string | RegExp; has?: Locator }): Locator;
  getByRole(role: string, options?: { name?: string | RegExp; exact?: boolean }): Locator;
  getByTestId(id: string): Locator;
  getByText(text: string | RegExp, options?: { exact?: boolean }): Locator;
  getByLabel(text: string | RegExp, options?: { exact?: boolean }): Locator;
  locator(selector: string): Locator;
  innerText(): Promise<string>;
  textContent(): Promise<string | null>;
  getAttribute(name: string): Promise<string | null>;
  isVisible(): Promise<boolean>;
  scrollIntoViewIfNeeded(): Promise<void>;
  selectOption(value: string): Promise<unknown>;
  waitFor(options?: { state?: string; timeout?: number }): Promise<void>;
  fill(value: string): Promise<void>;
  evaluate(fn: (element: HTMLElement) => void): Promise<void>;
}
interface Page extends Locator {
  url(): string;
  evaluate<T, A = unknown>(fn: (arg: A) => T | Promise<T>, arg?: A): Promise<T>;
  keyboard: { type(text: string): Promise<void>; press(key: string): Promise<void> };
  screenshot(options: { path: string; fullPage?: boolean }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
}
interface ElectronApplication {
  firstWindow(): Promise<Page>;
  windows(): Page[];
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
  question: string;
  pages: Array<{ url: string; state: string; origin: string; capturePath?: string }>;
  findings: Array<{ claim: string; url: string; quote: string; verified: boolean }>;
  pending: string[];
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
setControl("script", "open");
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

/** What the fake child does next: the full script or "hold"; a closed gate holds its submit. */
function setControl(child: "script" | "hold", gate: "open" | "closed"): void {
  writeFileSync(controlPath, JSON.stringify({ child, gate }));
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
  await app.firstWindow();
  // The embedded browser's restored tabs are pages too: the app's window is the one not on the
  // fixture origin.
  const page = await waitUntil("the app window", async () =>
    app.windows().find((candidate) => !candidate.url().startsWith(origin)),
  );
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
  // A side panel slides in: wait for its transition to end so the layout is final.
  await waitUntil("the layout to settle", () =>
    page.evaluate(() =>
      document.getAnimations().every((animation) => !(animation instanceof CSSTransition)),
    ),
  );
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

function subagentsToggle(page: Page): Locator {
  return page.getByTestId("subagents-toggle");
}

function subagentsPanel(page: Page): Locator {
  return page.getByTestId("subagents-panel");
}

async function openSubagents(page: Page): Promise<Locator> {
  const toggle = subagentsToggle(page);
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  const panel = subagentsPanel(page);
  await panel.waitFor();
  return panel;
}

async function closeSubagents(page: Page): Promise<void> {
  const toggle = subagentsToggle(page);
  if ((await toggle.getAttribute("aria-expanded")) === "true") await toggle.click();
  await waitUntil(
    "the Subagents panel to close",
    async () => (await toggle.getAttribute("aria-expanded")) !== "true",
  );
}

function runRow(page: Page, runId: string): Locator {
  return subagentsPanel(page).locator(`[data-testid="subagent-row"][data-run-id="${runId}"]`);
}

function childPane(page: Page, runId: string): Locator {
  return page.locator(`[data-testid="child-session-pane"][data-run-id="${runId}"]`);
}

/** Opens the child chat of a run from the sidebar list. */
async function openChild(page: Page, runId: string): Promise<Locator> {
  const pane = childPane(page, runId);
  if ((await pane.count()) && (await pane.isVisible())) return pane;
  await openSubagents(page);
  const back = subagentsPanel(page).getByRole("button", { name: "Back to subagents" });
  if (await back.count()) await back.click();
  await runRow(page, runId).click();
  await pane.waitFor();
  return pane;
}

/** Opens every collapsed "Thinking" group of the child chat so its steps are visible. */
async function expandSteps(pane: Locator): Promise<void> {
  await pane.evaluate((element) => {
    for (const details of element.querySelectorAll("details")) details.open = true;
  });
}

async function toolSteps(pane: Locator): Promise<string> {
  const steps = pane.getByTestId("tool-step");
  const texts: string[] = [];
  for (let index = 0; index < (await steps.count()); index += 1) {
    texts.push((await steps.nth(index).textContent()) ?? "");
  }
  return texts.join("\n");
}

// Result cards of the main conversation, not the copy inside a child chat in the sidebar.
const MAIN = ':not([data-testid="subagents-panel"] *)';

function cards(page: Page): Locator {
  return page.locator(`[data-testid="research-result-card"]${MAIN}`);
}

function cardFor(page: Page, runId: string): Locator {
  return page.locator(`[data-testid="research-result-card"][data-run-id="${runId}"]${MAIN}`);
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

/** Nothing on screen asks the person to approve anything. */
async function asksForApproval(page: Page): Promise<boolean> {
  const text = await page.evaluate(() => document.body.innerText);
  return /approv|aprova/i.test(text);
}

function codexMessages(): Array<{ id?: unknown; method?: string; result?: unknown }> {
  return readFileSync(codexLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { id?: unknown; method?: string; result?: unknown });
}

/** Fails as soon as a result card for the run shows up within the window. */
async function noCardFor(page: Page, runId: string, windowMs: number): Promise<boolean> {
  const deadline = Date.now() + windowMs;
  while (Date.now() < deadline) {
    if ((await cardFor(page, runId).count()) > 0) return false;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return (await cardFor(page, runId).count()) === 0;
}

const COMPARE = (urls: string[]) => `Compare these suppliers: ${urls.join(" ")}`;
const QUESTION = "Compare the CX-40 box offers of the three suppliers";
const knownRuns = new Set<string>();
let app: ElectronApplication | null = null;

try {
  // --- 1: ask for the comparison; follow the child in the Subagents sidebar while it runs. ---
  let launched = await launch();
  app = launched.app;
  let page = launched.page;

  await page.getByRole("option", { name: "Create new agent" }).click();
  const creation = page.getByRole("article", { name: "Create agent" });
  await creation.getByRole("button", { name: /^Onboarding model/ }).click();
  await page
    .getByRole("dialog", { name: "Choose agent model" })
    .getByRole("option", { name: /^Luna/ })
    .click();
  await creation.getByLabel("New agent name").fill("Pesquisador");
  await creation.getByLabel("What it's for").fill("Research & writing");
  await creation.getByRole("button", { name: "Continue" }).click();
  await creation.getByRole("button", { name: "Write it myself" }).click();
  await creation.getByRole("button", { name: "Save" }).click();
  await page.getByRole("article", { name: "Create agent" }).waitFor({ state: "detached" });
  const bot = await waitUntil("the test agent", async () => {
    const bots = await page.evaluate(() =>
      (window as unknown as OpenbotWindow).openbot.agent.listBots(),
    );
    return bots.length === 1 && bots[0].name === "Pesquisador" ? bots[0] : undefined;
  });

  // The child stops before its submit until the gate opens: the running state can be seen.
  setControl("script", "closed");
  await sendMessage(page, bot.name, COMPARE([PAGE_A, PAGE_B, PAGE_C]));
  const first = await newRun(page, knownRuns, "the first research run");
  const routeMessage = page.getByText(/Route I chose: temporary helper \(ephemeral\) — because/);
  await routeMessage.first().waitFor({ timeout: 20_000 });
  check(await routeMessage.first().isVisible(), "the agent's chosen route is visible in its reply");
  await waitUntil("the child to reach its submit", async () => {
    const run = await runById(page, first.id);
    return (
      run?.status === "running" && run.pages.some((item) => item.url === PAGE_A && item.capturePath)
    );
  });
  await waitUntil(
    "the Subagents toggle to count one running child",
    async () =>
      (await subagentsToggle(page).getAttribute("data-running")) === "1" &&
      (await page.getByTestId("subagents-running-count").innerText()).trim() === "1",
  );
  check(true, "the Subagents toggle shows one running child");
  await openSubagents(page);
  const firstRow = runRow(page, first.id);
  await firstRow.waitFor();
  check(
    (await firstRow.getAttribute("data-status")) === "running" &&
      (await firstRow.getByTestId("subagent-status").innerText()).trim() === "running",
    "the sidebar row of the child is running",
  );
  check(
    (await subagentsPanel(page)
      .getByRole("button", { name: `Open subagent ${QUESTION}` })
      .count()) === 1,
    "the row is named after the delegated question",
  );
  await shot(page, "08-barra-lateral-subagentes.png");

  // --- 2: the child chat, live and then done. ---
  let pane = await openChild(page, first.id);
  const childLog = pane.getByRole("log", { name: "Child session" });
  await pane.getByRole("status", { name: "Subagent is working" }).waitFor();
  await waitUntil("the child's tool steps", async () => {
    await expandSteps(pane);
    const steps = await toolSteps(pane);
    return steps.includes("openbot_research.capture_page") ? steps : undefined;
  });
  const liveSteps = await toolSteps(pane);
  const liveText = await childLog.innerText();
  check(
    liveText.includes(QUESTION) &&
      liveText.includes("Opening the supplier pages and following their links."),
    "the child chat shows the question and the child's own text",
  );
  check(
    liveSteps.includes(`openbot_browser.open ${PAGE_A}`) &&
      liveSteps.includes("openbot_browser.snapshot") &&
      liveSteps.includes(`openbot_research.read_page ${PAGE_B}`) &&
      liveSteps.includes(`openbot_research.capture_page ${PAGE_A}`),
    "the child chat shows its tool steps, the browser steps included",
  );
  check(fetchesOf(PAGE_D) === 0, "page D, only linked from A, was not fetched before the submit");
  await pane
    .getByTestId("tool-step")
    .last()
    .evaluate((element) => element.scrollIntoView({ block: "end" }));
  await shot(page, "09-chat-filho-ao-vivo.png");

  setControl("script", "open");
  await cardFor(page, first.id).waitFor({ timeout: 30_000 });
  await pane.getByRole("status", { name: "Subagent is working" }).waitFor({ state: "hidden" });
  await childLog.getByTestId("research-result-card").waitFor({ timeout: 10_000 });
  await childLog
    .getByText("Result submitted to the agent that asked.", { exact: true })
    .waitFor({ timeout: 10_000 });
  await expandSteps(pane);
  check(
    (await toolSteps(pane)).includes("openbot_research.submit_result"),
    "the finished child chat shows the submit step and the result",
  );
  check(
    (await pane.getByTestId("subagent-status").first().innerText()).trim() === "partial",
    "the child pane shows the run as partial",
  );
  await childLog
    .getByText("Result submitted to the agent that asked.", { exact: true })
    .evaluate((element) => element.scrollIntoView({ block: "end" }));
  await shot(page, "10-chat-filho-concluido.png");

  // --- 3: the result card in the main conversation. ---
  const firstRun = (await runById(page, first.id)) as RunView;
  const pageD = firstRun.pages.find((item) => item.url === PAGE_D);
  check(
    pageD?.origin === "cited" && pageD.state === "available" && fetchesOf(PAGE_D) > 0,
    `the app fetched page D when the result arrived (D requests: ${fetchesOf(PAGE_D)})`,
  );
  await closeSubagents(page);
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
  check((await findings.count()) === 5, "five findings are listed");
  for (const [url, quote] of [
    [PAGE_A, "A caixa modelo CX-40 custa R$ 4,80 por unidade"],
    [PAGE_B, "A caixa modelo CX-40 sai por R$ 3,90 a unidade"],
    [PAGE_C, "A mesma caixa modelo CX-40 sai por R$ 5,10 a unidade"],
    [PAGE_D, "A caixa modelo CX-40 custa R$ 4,20 por unidade na Delta"],
  ] as const) {
    const text = await findings.filter({ hasText: quote }).first().innerText();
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
  check(!(await asksForApproval(page)), "nothing on screen asks for an approval");
  await page
    .getByText(/^Compare these suppliers:/)
    .first()
    .evaluate((element) => element.scrollIntoView({ block: "start" }));
  await card.getByRole("region", { name: "Findings" }).scrollIntoViewIfNeeded();
  await shot(page, "11-resultado-com-fontes.png");

  // --- 4: revoke B from the child pane, then ask again. ---
  await card.getByRole("button", { name: "Open research" }).click();
  pane = childPane(page, first.id);
  await pane.waitFor();
  const pagesRegion = pane.getByTestId("subagent-pages");
  await pagesRegion.getByRole("button", { name: `Revoke ${PAGE_B}` }).click();
  await waitUntil("B revoked", async () =>
    (await board(page)).revocations[bot.id]?.includes(PAGE_B),
  );
  await waitUntil("B's page row to show it revoked", async () => {
    const rows = pagesRegion.getByTestId("subagent-page").filter({ hasText: PAGE_B });
    return (await rows.first().getAttribute("data-page-state")) === "revoked";
  });
  check(true, "the child pane shows page B revoked");
  await closeSubagents(page);
  const betaFinding = cardFor(page, first.id)
    .getByTestId("research-finding")
    .filter({ hasText: "A caixa modelo CX-40 sai por R$ 3,90 a unidade" });
  await betaFinding.getByTestId("research-unsupported").waitFor({ timeout: 10_000 });
  check(true, "after revoking B, its old finding shows not supported");

  const bFetchesBefore = fetchesOf(PAGE_B);
  const aFetchesBefore = fetchesOf(PAGE_A);
  await sendMessage(page, bot.name, COMPARE([PAGE_A, PAGE_B, PAGE_C]));
  const second = await newRun(page, knownRuns, "the second research run");
  await cardFor(page, second.id).waitFor({ timeout: 30_000 });
  const secondRun = (await runById(page, second.id)) as RunView;
  check(
    fetchesOf(PAGE_B) === bFetchesBefore && fetchesOf(PAGE_A) > aFetchesBefore,
    `B was not fetched in the second run (B requests ${bFetchesBefore} -> ${fetchesOf(PAGE_B)})`,
  );
  check(
    secondRun.findings.find((finding) => finding.url === PAGE_B)?.verified === false &&
      secondRun.pending.includes(`Page revoked: ${PAGE_B}`) &&
      secondRun.pending.some((item) =>
        item.startsWith("Finding without a verified quote: Beta sells the CX-40 box"),
      ),
    "in the new run B is refused: its finding is not supported and listed as pending",
  );
  const secondCard = cardFor(page, second.id);
  const secondBeta = secondCard
    .getByTestId("research-finding")
    .filter({ hasText: "A caixa modelo CX-40 sai por R$ 3,90 a unidade" });
  check(
    (await secondBeta.getByTestId("research-unsupported").count()) === 1 &&
      (await secondCard.getByRole("region", { name: "Pending" }).innerText()).includes(
        `Page revoked: ${PAGE_B}`,
      ),
    "the new result card shows B not supported and pending",
  );
  check((await cards(page).count()) === 2, "one new result card for the second run");
  pane = await openChild(page, second.id);
  await expandSteps(pane);
  check(
    (await toolSteps(pane)).includes(`openbot_research.read_page ${PAGE_B} (failed)`),
    "the child chat shows the read of B refused",
  );
  await closeSubagents(page);
  await secondCard
    .getByRole("region", { name: "Pending" })
    .evaluate((element) => element.scrollIntoView({ block: "end" }));
  await shot(page, "12-pagina-revogada.png");

  // --- 5: cancel a run whose child is stalled and answers late. ---
  setControl("hold", "open");
  await sendMessage(page, bot.name, COMPARE([PAGE_A, PAGE_C]));
  const third = await newRun(page, knownRuns, "the cancelled research run");
  pane = await openChild(page, third.id);
  await waitUntil("the stalled child to read page A", async () => {
    const run = await runById(page, third.id);
    await expandSteps(pane);
    return (
      run?.status === "running" &&
      run.childTurnId &&
      (await toolSteps(pane)).includes(`openbot_research.read_page ${PAGE_A}`)
    );
  });
  await pane.getByRole("button", { name: "Cancel research" }).click();
  const lateAnswer = await waitUntil("the late submit to be answered", async () =>
    codexMessages().find(
      (message) => String(message.id).startsWith("late-submit-") && !message.method,
    ),
  );
  check(
    JSON.stringify(lateAnswer.result).includes("no longer active"),
    "the child's late submit is refused",
  );
  await waitUntil(
    "the child pane to show the run cancelled",
    async () =>
      (await pane.getByTestId("subagent-status").first().innerText()).trim() === "cancelled",
  );
  check(true, "the child pane shows the run as cancelled");
  await shot(page, "13-pesquisa-cancelada.png");
  check(await noCardFor(page, third.id, 10_000), "no result card arrived within 10 s");
  const cancelled = (await runById(page, third.id)) as RunView;
  check(
    cancelled.status === "cancelled" &&
      cancelled.deliveredMessageId === null &&
      (await cards(page).count()) === 2,
    "the run is cancelled and delivered nothing",
  );
  await closeSubagents(page);

  // --- 6: kill the app during a run, then relaunch with the same userData. ---
  await sendMessage(page, bot.name, COMPARE([PAGE_A, PAGE_C]));
  const fourth = await newRun(page, knownRuns, "the run interrupted by the restart");
  const savedChat = join(userData, "research", fourth.id, "conversation.json");
  await waitUntil("the fourth child chat to be saved with its first step", async () => {
    const run = await runById(page, fourth.id);
    return (
      run?.status === "running" &&
      run.childTurnId &&
      existsSync(savedChat) &&
      readFileSync(savedChat, "utf8").includes("read_page")
    );
  });
  const killed = app.process();
  const exited = new Promise((resolve) => killed.once("exit", resolve));
  killed.kill("SIGKILL");
  await exited;
  app = null;
  setControl("script", "open");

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
  check(await noCardFor(page, fourth.id, 3_000), "no result card was added after the relaunch");
  check((await cards(page).count()) === 2, "the conversation still has its two result cards");
  const kept = afterRestart.runs.find((run) => run.id === first.id);
  check(
    afterRestart.runs.length === 4 &&
      kept?.findings.filter((finding) => finding.verified).length === 4 &&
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
  await openSubagents(page);
  await runRow(page, fourth.id).waitFor();
  const statuses: Record<string, string | null> = {};
  for (const run of [first, second, third, fourth]) {
    statuses[run.id] = await runRow(page, run.id).getAttribute("data-status");
  }
  check(
    statuses[first.id] === "partial" &&
      statuses[second.id] === "partial" &&
      statuses[third.id] === "cancelled" &&
      statuses[fourth.id] === "interrupted",
    `the sidebar lists the four runs with their states (${Object.values(statuses).join(", ")})`,
  );
  check(!(await asksForApproval(page)), "after the restart nothing asks for an approval");
  await shot(page, "14-apos-reinicio.png");
  pane = await openChild(page, fourth.id);
  const restoredLog = pane.getByRole("log", { name: "Child session" });
  await restoredLog.getByText(QUESTION).first().waitFor({ timeout: 10_000 });
  await expandSteps(pane);
  check(
    (await toolSteps(pane)).includes(`openbot_research.read_page ${PAGE_A}`) &&
      (await pane.getByRole("status", { name: "Subagent is working" }).count()) === 0,
    "the interrupted child's chat is still readable after the restart",
  );
  pane = await openChild(page, first.id);
  await expandSteps(pane);
  check(
    (await toolSteps(pane)).includes(`openbot_browser.open ${PAGE_A}`),
    "the first child's chat is still readable after the restart",
  );
} catch (error) {
  failures.push(error instanceof Error ? (error.stack ?? error.message) : String(error));
} finally {
  if (app) {
    const appProcess = app.process();
    try {
      const page = app.windows().find((candidate) => !candidate.url().startsWith(origin));
      await page?.screenshot({ path: join(root, "failure.png") }).catch(() => undefined);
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
    .filter((name) => /^\d\d-.*\.png$/.test(name))
    .join(", ")}\n`,
);
rmSync(root, { recursive: true, force: true });
