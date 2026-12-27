/**
 * Owner scenario of phase 01 of the `contexto-do-agente` evolution (guided creation and the
 * agent's prompt), exercised in the real built Electron app with a fake Codex app-server. The
 * fake drafts the questions and the prompt, keeps each thread's standing instructions (sent on
 * thread/start and thread/inject_items) and answers a contract review that reflects them: it points
 * out the penalty clause ("multa") only when the instructions ask for it. Nothing leaves the
 * machine.
 *
 *   bun run test:context-e2e [screenshot-dir]                (builds, then runs this script)
 *   xvfb-run -a bun scripts/agent-context-e2e.ts [dir]       (headless Linux, after a build)
 *
 * Screenshots go to out/agent-context-e2e unless a directory is given. The app enables
 * Chromium's sandbox, which refuses root: run it as a regular user, or, as root, set
 * OPENBOT_E2E_USER=<user> and the script reruns itself as that user under `xvfb-run -a`.
 * Set OPENBOT_E2E_KEEP=1 to keep the temp profile.
 *
 * Steps: + → Create new agent → model → name and purpose; the app closes and reopens and the
 * creation resumes at the same step with the real name; Help me write it → two options picked on
 * the multi-select question, one more answered, the third skipped → the sectioned proposal, one
 * line changed, saved → a contract is reviewed without the penalty clause → Settings previews the
 * prompt → Edit in Context → Edit, "Sempre aponte a cláusula de multa." →
 * "Instructions updated" → the next contract review points the penalty clause out. A legacy
 * agent (description, no conversation) gets no guided flow and shows its description in Context.
 *
 * Phase 02 (notes and files): in Context the owner adds the note "Clientes" and the purchasing
 * policy, a compressed PDF whose text the agent reads; its original is then deleted from its folder
 * and the next review names both. A file dropped on Context joins it and never the message. The
 * policy is removed: its copy leaves the agent's folder and the agent says it no longer has it. A
 * standing rule stated in the chat becomes a card: the owner edits it and adds it, and it reaches
 * the next message; a second one is dismissed and nothing of it is kept.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, type Page } from "playwright-core";
import { pdfFixture } from "../src/backend/pdf-fixture";

const ROOT = resolve(import.meta.dirname, "..");
const MAIN = join(ROOT, "out", "main", "index.js");
const shotsDir = resolve(process.argv[2] ?? join(ROOT, "out", "agent-context-e2e"));

const AGENT_NAME = "Revisor de contratos";
const AGENT_PURPOSE = "Revisa contratos de fornecedor antes da assinatura";
const LEGACY_ID = "legacy-compras";
const LEGACY_NAME = "Assistente de compras";
const LEGACY_DESCRIPTION =
  "Você acompanha os pedidos de compra da empresa. Confira fornecedor, prazo de entrega e valor antes de aprovar qualquer pedido.";
/** The sentence of the proposal the owner rewrites, and what replaces it. */
const ORIGINAL_SENTENCE = "- Responda em tópicos curtos.";
const CHANGED_SENTENCE = "- Responda em português, em no máximo cinco tópicos.";
const PENALTY_RULE = "Sempre aponte a cláusula de multa.";
const CONTRACT_1 =
  "Contrato de fornecimento de embalagens: vigência de 12 meses, R$ 8.000 por mês, reajuste anual pelo IPCA, multa de 10% por rescisão antecipada.";
const CONTRACT_2 =
  "Contrato de manutenção predial: vigência de 24 meses, R$ 3.500 por mês, multa de 20% do saldo restante em caso de rescisão.";

const NOTE_TITLE = "Clientes";
const NOTE_TEXT = "O cliente principal é a Acme; nunca cite preços em resumos.";
const POLICY_FILE = "politica-compras.pdf";
const RULE = "Todo resumo em tópicos.";
const EDITED_RULE = "Todo resumo em tópicos curtos.";
const DECLINED_RULE = "Assinar sempre como equipe de compras.";
const POLICY_RULE = "Contratos acima de 12 meses exigem duas cotações.";

const appOutput: string[] = [];

function log(line: string): void {
  process.stdout.write(`context-e2e: ${line}\n`);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

/**
 * A Codex app-server. Drafting threads (marked by Bastion's setup instructions) answer with
 * three questions, then a prompt built from the answers. Agent threads answer a contract review
 * that follows the thread's current standing instructions. Threads, their instructions and
 * turns are kept on disk, like real Codex, so they survive app restarts.
 */
async function writeFakeCodex(directory: string): Promise<string> {
  const executable = join(directory, "codex");
  await writeFile(
    executable,
    `#!/usr/bin/env node
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.144.1\\n");
  process.exit(0);
}
const fs = require("node:fs");
const statePath = process.env.OPENBOT_E2E_CODEX_STATE;
const state = fs.existsSync(statePath)
  ? JSON.parse(fs.readFileSync(statePath, "utf8"))
  : { counter: 0, instructions: {}, drafting: [], turns: [] };
const save = () => fs.writeFileSync(statePath, JSON.stringify(state));
const log = (entry) => fs.appendFileSync(statePath + ".log", JSON.stringify(entry) + "\\n");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const QUESTIONS = { questions: [
  { id: "q1", header: "Para quem", question: "Para quem você revisa esses contratos?", options: ["Compras", "Jurídico", "Diretoria"], multiSelect: true },
  { id: "q2", header: "Tom", question: "Que tom as revisões devem ter?", options: ["Direto e objetivo", "Detalhado"] },
  { id: "q3", header: "Valores", question: "Algum valor acima do qual eu devo pedir aprovação?", options: ["R$ 10.000", "R$ 50.000"] }
] };
function draftPrompt(request) {
  const answers = {};
  for (const line of request.split("\\n")) {
    const match = /^- (.*\\?) (.*)$/.exec(line);
    if (match && match[2] !== "(skipped)") answers[match[1]] = match[2];
  }
  const who = answers[QUESTIONS.questions[0].question];
  const tone = answers[QUESTIONS.questions[1].question];
  return [
    "## Função",
    "Você é o Revisor de contratos. Você revisa contratos de fornecedor antes da assinatura" + (who ? ", para " + who + "." : "."),
    "",
    "## Como trabalhar",
    "- Em cada contrato, confira prazo, valor, reajuste e responsabilidades de cada parte.",
    tone ? "- Use um tom " + tone.toLowerCase() + "." : null,
    "",
    "## Evite",
    "- Não invente cláusulas que não estão no texto.",
    "",
    "## Formato da resposta",
    "- Responda em tópicos curtos."
  ].filter((line) => line !== null).join("\\n");
}
function review(instructions) {
  if (!/Revisor de contratos/.test(instructions)) return "Recebi o texto. (sem instruções de revisão)";
  const head = "Revisão do contrato: prazo, valor e reajuste conferidos.";
  return /multa/i.test(instructions)
    ? head + " Cláusula de multa apontada: confira o percentual e quando ela se aplica antes de assinar."
    : head + " Nada a apontar sobre responsabilidades (sem menção à multa).";
}
// What the notes and files of Context add, read as a provider does: from the instructions alone.
function withContext(instructions, asked, text) {
  const note = /<context_note title="([^"]*)">/.exec(instructions);
  const policy = /^- "(politica-compras\\.pdf)": .*\\/politica-compras\\.pdf \\(text: (\\/.*)\\)$/m.exec(instructions);
  // This provider cannot open a PDF: it reads the text Bastion took from it.
  const readPolicy = () => fs.readFileSync(policy[2], "utf8").replace("--- page 1 ---", "").trim();
  if (/^A partir de agora/.test(asked)) return "Sugeri uma nota; ela só vale se você aceitar.";
  if (/tópicos curtos/.test(instructions)) text = "• " + text;
  if (/^E a política/.test(asked)) {
    return policy ? "A política: " + readPolicy()
      : /^Removed by the person: the file "politica-compras\\.pdf"\\./m.test(instructions) ? "Não tenho mais esse arquivo." : "(sem aviso da remoção)";
  }
  return text
    + (note ? " Sem citar preços, segundo a nota " + note[1] + "." : "")
    + (policy ? " Pela política em " + policy[1] + ": " + readPolicy() : "");
}
function finishTurn(threadId, turnId, items, text) {
  write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
  setTimeout(() => {
    const item = { type: "agentMessage", id: "message-" + turnId, text, phase: "final_answer" };
    write({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId: item.id, delta: text } });
    const turn = state.turns.find((candidate) => candidate.id === turnId);
    if (turn) {
      turn.status = "completed";
      turn.items = [...items, item];
      save();
    }
    write({ method: "item/completed", params: { threadId, turnId, item } });
    write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
  }, 300);
}
// What to do once Bastion answered a tool call.
const calls = new Map();
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    newline = buffer.indexOf("\\n");
    if (!line) continue;
    const message = JSON.parse(line);
    if (!message.method && calls.has(message.id)) {
      log({ method: "tool answer", result: JSON.stringify(message.result || message.error) });
      calls.get(message.id)();
      calls.delete(message.id);
      continue;
    }
    if (!message.method || message.id === undefined) continue;
    const params = message.params || {};
    switch (message.method) {
      case "account/read":
        write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
        break;
      case "account/rateLimits/read":
        write({ id: message.id, result: { rateLimits: null, rateLimitsByLimitId: null } });
        break;
      case "model/list":
        write({ id: message.id, result: { data: [
          { model: "gpt-5.6-luna", displayName: "GPT-5.6 Luna", defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }, { reasoningEffort: "high" }] },
          { model: "gpt-5.6-terra", displayName: "GPT-5.6 Terra", defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }] }
        ] } });
        break;
      case "plugin/list":
        write({ id: message.id, result: { marketplaces: [] } });
        break;
      case "config/read":
        write({ id: message.id, result: { config: {} } });
        break;
      case "mcpServerStatus/list":
        write({ id: message.id, result: { data: [], nextCursor: null } });
        break;
      case "thread/start": {
        const threadId = "thread-" + (++state.counter);
        const instructions = String(params.developerInstructions || "");
        if (instructions.startsWith("BASTION_AGENT_SETUP_DRAFT")) state.drafting.push(threadId);
        else state.instructions[threadId] = instructions;
        log({ method: "thread/start", threadId, model: params.model, drafting: state.drafting.includes(threadId), multa: /multa/i.test(instructions), suggests: (params.dynamicTools || []).some((entry) => entry.name === "bastion_context") });
        save();
        write({ id: message.id, result: { thread: { id: threadId, turns: [] } } });
        break;
      }
      case "thread/resume":
        if (typeof params.developerInstructions === "string") {
          // As in Codex, a resume does not change what the model already follows.
          log({ method: "thread/resume", threadId: params.threadId, multa: /multa/i.test(params.developerInstructions) });
        }
        write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
        break;
      case "thread/inject_items": {
        const text = (params.items || []).flatMap((item) => (item.content || []).map((part) => part.text || "")).join("\\n");
        state.instructions[params.threadId] = text;
        log({ method: "thread/inject_items", threadId: params.threadId, multa: /multa/i.test(text) });
        save();
        write({ id: message.id, result: {} });
        break;
      }
      case "thread/unarchive":
        write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
        break;
      case "thread/read":
        write({ id: message.id, result: { thread: { id: params.threadId, turns: state.turns.filter((turn) => turn.threadId === params.threadId).map(({ threadId, ...turn }) => turn) } } });
        break;
      case "turn/start": {
        const threadId = params.threadId;
        const turnId = "turn-" + (++state.counter);
        const asked = (params.input || []).map((item) => item.text || "").join(" ");
        write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
        if (state.drafting.includes(threadId)) {
          const text = asked.startsWith("Task: ask questions.")
            ? JSON.stringify(QUESTIONS)
            : JSON.stringify({ prompt: draftPrompt(asked) });
          log({ method: "draft", threadId, task: asked.split("\\n")[0] });
          finishTurn(threadId, turnId, [], text);
          break;
        }
        const user = { type: "userMessage", id: "user-" + turnId, clientId: params.clientUserMessageId, content: params.input || [] };
        state.turns.push({ threadId, id: turnId, status: "inProgress", items: [user] });
        save();
        const instructions = state.instructions[threadId] || "";
        const text = withContext(instructions, asked, review(instructions));
        log({ method: "turn/start", threadId, reply: text });
        const rule = /^A partir de agora: (.*)$/.exec(asked);
        if (rule) {
          calls.set("tool-" + turnId, () => finishTurn(threadId, turnId, [user], text));
          write({ id: "tool-" + turnId, method: "item/tool/call", params: { threadId, turnId, callId: "call-" + turnId, namespace: "bastion_context", tool: "suggest_note", arguments: { title: "Resumos", text: rule[1] } } });
          break;
        }
        finishTurn(threadId, turnId, [user], text);
        break;
      }
      case "turn/interrupt":
        write({ id: message.id, result: {} });
        break;
      default:
        write({ id: message.id, result: {} });
    }
  }
});
`,
  );
  await chmod(executable, 0o755);
  return executable;
}

interface Env {
  root: string;
  env: Record<string, string>;
}

async function launch(context: Env): Promise<{ app: ElectronApplication; page: Page }> {
  const require = createRequire(import.meta.url);
  const electron = require("electron") as unknown as string;
  const app = await _electron.launch({
    executablePath: electron,
    args: ["--no-sandbox", "--password-store=basic", ROOT],
    env: context.env,
    cwd: context.root,
    timeout: 60_000,
  });
  app.process().stdout?.on("data", (chunk) => appOutput.push(String(chunk)));
  app.process().stderr?.on("data", (chunk) => appOutput.push(String(chunk)));
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await app
    .evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.setContentSize(1280, 800);
    })
    .catch(() => undefined);
  await page.setViewportSize({ width: 1280, height: 800 }).catch(() => undefined);
  return { app, page };
}

async function shot(page: Page, name: string): Promise<void> {
  // Let entry animations settle so the capture shows the final state.
  await page.waitForTimeout(450);
  const path = join(shotsDir, name);
  await page.screenshot({ path });
  log(`screenshot ${path}`);
}

async function waitFor(
  check: () => boolean | Promise<boolean>,
  what: string,
  timeout = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error(`Timed out waiting for ${what}.`);
}

function selectAgent(page: Page, name: string) {
  return page.locator("nav[aria-label='Bot list'] button.bot-row").filter({ hasText: name });
}

/** The Subagents button of the header opens one panel: Subagents, Context and Routines. */
async function openContext(page: Page) {
  const toggle = page.getByTestId("subagents-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  const panel = page.getByTestId("subagents-panel");
  await panel.waitFor();
  const tabs = (await panel.getByRole("tab").allInnerTexts()).map((tab) => tab.trim());
  assert(
    tabs.join(",") === "Subagents,Context,Routines",
    `the panel has the Subagents, Context and Routines tabs (got ${tabs.join(",")})`,
  );
  await panel.getByRole("tab", { name: "Context" }).click();
  const context = panel.getByRole("region", { name: "Context" });
  await context.waitFor();
  return context;
}

/** Settings' Instructions preview, then its "Edit in Context" button, onto the Context tab. */
async function openContextFromSettings(page: Page) {
  await page.getByRole("button", { name: "View agent settings" }).click();
  const settings = page.getByRole("complementary", { name: "Agent settings" });
  const instructions = settings.getByRole("region", { name: "Instructions" });
  await instructions.waitFor();
  const preview = (
    await instructions.getByTestId("settings-instructions-preview").innerText()
  ).trim();
  assert(preview.startsWith("## Função"), `Settings previews the prompt (got ${preview})`);
  await instructions.getByRole("button", { name: "Edit in Context" }).click();
  const panel = page.getByTestId("subagents-panel");
  await panel.waitFor();
  const selected = panel.getByRole("tab", { name: "Context" });
  assert(
    (await selected.getAttribute("aria-selected")) === "true",
    "Edit in Context opens Context",
  );
  const context = panel.getByRole("region", { name: "Context" });
  await context.waitFor();
  return context;
}

async function closePanel(page: Page): Promise<void> {
  const close = page.getByRole("button", { name: "Close subagents" });
  if (await close.count()) await close.click();
}

async function sendMessage(page: Page, text: string): Promise<void> {
  const composer = page.getByRole("textbox", { name: /^Message / });
  await composer.click();
  await page.keyboard.type(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

async function main(): Promise<void> {
  assert(existsSync(MAIN), `${MAIN} is missing: run \`bun run build\` first.`);
  await mkdir(shotsDir, { recursive: true });
  const root = await mkdtemp(join(tmpdir(), "bastion-context-e2e-"));
  const home = join(root, "home");
  const config = join(root, "config");
  const userData = join(config, "OpenBot Dev");
  await mkdir(home, { recursive: true });
  await mkdir(userData, { recursive: true });
  await writeFile(
    join(userData, "openbot-setup-v2.json"),
    JSON.stringify({
      version: 2,
      preferredProvider: "codex",
      completedAt: new Date().toISOString(),
    }),
  );
  // An agent from before the guided creation: a description, no setup, no conversation yet.
  const legacyWorkspace = join(home, "OpenBot", "Bots", LEGACY_ID);
  await mkdir(legacyWorkspace, { recursive: true });
  await writeFile(
    join(userData, "bots.json"),
    `${JSON.stringify(
      {
        version: 1,
        examplesInitialized: true,
        bots: [
          {
            id: LEGACY_ID,
            name: LEGACY_NAME,
            role: "Pedidos de compra",
            description: LEGACY_DESCRIPTION,
            notifications: true,
            model: "gpt-5.6-luna",
            reasoningEffort: "medium",
            threadId: null,
            workspacePath: legacyWorkspace,
            preview: "No messages yet",
            updatedAt: null,
            avatarShape: "galet",
            avatarColor: "auto",
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
  const codex = await writeFakeCodex(root);
  const codexState = join(root, "codex-state.json");
  const context: Env = {
    root,
    env: {
      ...(Object.fromEntries(
        Object.entries(process.env).filter(([, value]) => value !== undefined),
      ) as Record<string, string>),
      ELECTRON_DISABLE_SANDBOX: "1",
      HOME: home,
      XDG_CONFIG_HOME: config,
      LANG: "en_US.UTF-8",
      TZ: "UTC",
      OPENBOT_CODEX_PATH: codex,
      OPENBOT_E2E_CODEX_STATE: codexState,
      OPENBOT_ALLOW_BASIC_SECRET: "1",
    },
  };
  let running: ElectronApplication | null = null;
  const results: string[] = [];
  try {
    let { app, page } = await launch(context);
    running = app;
    await selectAgent(page, LEGACY_NAME).waitFor();

    // 1. + → Create new agent → model → name and purpose.
    await page.getByRole("button", { name: "New agent" }).click();
    await page.getByRole("option", { name: "Create new agent" }).click();
    const creation = page.getByRole("article", { name: "Create agent" });
    await creation.getByLabel("New agent name").waitFor();
    await creation.getByRole("button", { name: /^Onboarding model:/ }).click();
    await page
      .getByRole("dialog", { name: "Choose agent model" })
      .getByRole("option", { name: /Terra/ })
      .click();
    await waitFor(
      async () =>
        /Terra/.test(
          (await creation
            .getByRole("button", { name: /^Onboarding model:/ })
            .getAttribute("aria-label")) ?? "",
        ),
      "model chosen",
    );
    await creation.getByLabel("New agent name").fill(AGENT_NAME);
    await creation.getByLabel("What it's for").fill(AGENT_PURPOSE);
    await shot(page, "01-identidade-com-atalhos.png");
    await creation.getByRole("button", { name: "Continue" }).click();
    await creation
      .getByText(`How do you want to write the instructions for ${AGENT_NAME}?`)
      .waitFor();
    results.push("1 + → Create new agent → model → name and purpose: passed");

    // 2. The app closes mid-creation and reopens at the same step, with the real name.
    await app.close();
    running = null;
    ({ app, page } = await launch(context));
    running = app;
    await selectAgent(page, AGENT_NAME).waitFor();
    assert(
      (await selectAgent(page, "New agent").count()) === 0,
      "no agent named 'New agent' after the restart",
    );
    await selectAgent(page, AGENT_NAME).click();
    const resumed = page.getByRole("article", { name: "Create agent" });
    await resumed
      .getByText(`How do you want to write the instructions for ${AGENT_NAME}?`)
      .waitFor();
    await resumed.getByText(AGENT_PURPOSE).first().waitFor();
    await shot(page, "08-criacao-retomada-apos-reiniciar.png");
    results.push("2 restart mid-creation → resumes at the writing step with the real name: passed");

    // 3. Help me write it → two questions answered (two options picked on the first), the third
    // skipped.
    await resumed.getByRole("button", { name: "Help me write it" }).click();
    const card = resumed.getByRole("region", { name: "Agent question" });
    await card.getByText("Para quem você revisa esses contratos?").waitFor();
    const forWhom = card.getByRole("group", { name: "Para quem" });
    await forWhom.getByRole("button", { name: "Compras" }).click();
    await forWhom.getByRole("button", { name: "Jurídico" }).click();
    assert(
      (await forWhom.locator('button[aria-pressed="true"]').count()) === 2,
      "two options picked on the multi-select question",
    );
    await card.getByRole("button", { name: "Direto e objetivo" }).click();
    await card.getByRole("button", { name: "Skip Valores" }).click();
    await card.locator('button[aria-label="Skip Valores"][aria-pressed="true"]').waitFor();
    await shot(page, "02-perguntas-com-pular.png");
    await card.getByRole("button", { name: "Continue" }).click();

    // 4. Read the proposal, change one sentence, save.
    const proposal = resumed.getByRole("region", { name: "Proposed prompt" });
    const editor = proposal.getByRole("textbox", { name: "Proposed prompt" });
    await editor.waitFor();
    const proposed = await editor.inputValue();
    assert(proposed.includes("Revisor de contratos"), "proposal names the agent");
    assert(proposed.includes("Compras, Jurídico"), "proposal uses both picked answers");
    for (const heading of [
      "## Função",
      "## Como trabalhar",
      "## Evite",
      "## Formato da resposta",
    ]) {
      assert(proposed.includes(heading), `proposal has the section ${heading}`);
    }
    assert(proposed.includes("direto e objetivo"), "proposal uses the second answer");
    assert(!/multa/i.test(proposed), "proposal does not mention the penalty clause");
    assert(proposed.includes(ORIGINAL_SENTENCE), "proposal has the sentence the owner rewrites");
    await editor.fill(proposed.replace(ORIGINAL_SENTENCE, CHANGED_SENTENCE));
    await shot(page, "03-proposta-de-prompt.png");
    await proposal.getByRole("button", { name: "Save" }).click();
    await page.getByRole("article", { name: "Create agent" }).waitFor({ state: "detached" });
    results.push(
      "3 Help me write it → 2 options picked + 1 answer + 1 skip → sectioned proposal edited and saved: passed",
    );

    // 5. A contract is reviewed following the prompt: no penalty clause.
    const replies = page.locator("article.message-entry-bot");
    await sendMessage(page, CONTRACT_1);
    const firstReply = replies.filter({ hasText: "Revisão do contrato" });
    await firstReply.first().waitFor();
    const firstText = (await firstReply.first().innerText()).trim();
    assert(
      firstText.includes("sem menção à multa"),
      `first review ignores the penalty: ${firstText}`,
    );
    await shot(page, "04-primeira-revisao-sem-multa.png");
    results.push(`4 first contract → "${firstText}": passed`);

    // 6. Settings shows the start of the prompt; Edit in Context → Edit, append the rule, save.
    const contextTab = await openContextFromSettings(page);
    const saved = (await contextTab.locator(".context-tab-prompt").innerText()).trim();
    assert(
      saved.includes(CHANGED_SENTENCE),
      "Context shows the saved prompt with the owner's sentence",
    );
    assert(!saved.includes(ORIGINAL_SENTENCE), "the rewritten sentence was replaced");
    await contextTab.getByRole("button", { name: "Edit" }).click();
    const contextEditor = contextTab.getByRole("textbox", { name: "Edit initial prompt" });
    await contextEditor.press("Control+End");
    await page.keyboard.type(`\n${PENALTY_RULE}`);
    await shot(page, "05-context-editando-prompt.png");
    await contextTab.getByRole("button", { name: "Save" }).click();
    await contextTab.getByRole("button", { name: "Edit" }).waitFor();
    assert(
      (await contextTab.locator(".context-tab-prompt").innerText()).includes(PENALTY_RULE),
      "Context shows the new rule",
    );
    const notice = page.getByRole("note").filter({ hasText: "Instructions updated" });
    await notice.first().waitFor();
    results.push('5 Context → Edit → Save → "Instructions updated": passed');

    // 7. The next contract follows the updated prompt: the penalty clause is pointed out.
    await sendMessage(page, CONTRACT_2);
    const secondReply = replies.filter({ hasText: "Cláusula de multa apontada" });
    await secondReply.first().waitFor();
    const secondText = (await secondReply.first().innerText()).trim();
    assert((await notice.count()) === 1, "one Instructions updated line");
    await closePanel(page);
    await shot(page, "06-instrucoes-atualizadas-e-multa.png");
    results.push(`6 second contract → "${secondText}": passed`);

    // 8. The legacy agent: no guided flow, its description is its prompt in Context.
    await selectAgent(page, LEGACY_NAME).click();
    await page.getByRole("textbox", { name: /^Message / }).waitFor();
    assert(
      (await page.getByRole("article", { name: "Create agent" }).count()) === 0,
      "legacy agent has no guided flow",
    );
    const legacyContext = await openContext(page);
    await legacyContext.getByText(LEGACY_DESCRIPTION).waitFor();
    await shot(page, "07-agente-antigo-context.png");
    results.push("7 legacy agent → no guided flow, description in Context: passed");

    // 9. The owner adds a note and a file to the first agent; the file's original goes away.
    await selectAgent(page, AGENT_NAME).click();
    const items = await openContext(page);
    await items.getByRole("button", { name: "Add note" }).click();
    await items.getByLabel("Note title").fill(NOTE_TITLE);
    await items.getByLabel("Note text").fill(NOTE_TEXT);
    await items.getByRole("button", { name: "Save" }).click();
    await items.getByText(NOTE_TEXT).waitFor();
    const originals = join(root, "originais");
    await mkdir(originals, { recursive: true });
    const policy = join(originals, POLICY_FILE);
    const pdf = pdfFixture([[POLICY_RULE]]);
    assert(!pdf.includes("Contratos"), "the PDF is compressed");
    await writeFile(policy, pdf);
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, policy);
    await items.getByRole("button", { name: "Add file" }).click();
    await items.getByRole("button", { name: POLICY_FILE, exact: true }).waitFor();
    await items.getByRole("button", { name: `Edit ${POLICY_FILE}` }).click();
    await items.getByLabel("File description").fill("Política de compras 2026");
    await items.getByRole("button", { name: "Save" }).click();
    await items.getByText("Política de compras 2026").waitFor();
    await rm(originals, { recursive: true });
    await shot(page, "09-context-nota-e-arquivo.png");
    await sendMessage(page, CONTRACT_1);
    const withBoth = replies.filter({ hasText: `segundo a nota ${NOTE_TITLE}` });
    await withBoth.first().waitFor();
    const bothText = (await withBoth.first().innerText()).trim();
    assert(bothText.includes(`Pela política em ${POLICY_FILE}: ${POLICY_RULE}`), bothText);
    results.push(`8 note + file, original deleted → "${bothText}": passed`);

    // 10. A real drop on Context joins it; the message being written gets no attachment.
    const dropped = join(root, "largado.txt");
    await writeFile(dropped, "x");
    const box = await page.getByTestId("context-drop-zone").boundingBox();
    assert(box, "Context is on screen");
    const cdp = await page.context().newCDPSession(page);
    const data = { items: [], files: [dropped], dragOperationsMask: 1 };
    for (const type of ["dragEnter", "dragOver", "drop"] as const) {
      await cdp.send("Input.dispatchDragEvent", { type, x: box.x + 60, y: box.y + 60, data });
    }
    await items.getByRole("button", { name: "largado.txt", exact: true }).waitFor();
    assert(
      (await page.locator(".composer-wrap").getByText("largado.txt").count()) === 0,
      "the dropped file is not attached to the message",
    );
    results.push("9 file dropped on Context → added there, no chat attachment: passed");

    // 11. The policy is removed: its copy goes at once, and the agent no longer has it.
    const botsFile = JSON.parse(await readFile(join(userData, "bots.json"), "utf8")) as {
      bots: { name: string; workspacePath: string }[];
    };
    const workspace = botsFile.bots.find((bot) => bot.name === AGENT_NAME)?.workspacePath ?? "";
    const copies = async () =>
      (await readdir(join(workspace, "bastion-context"), { recursive: true })).filter((path) =>
        path.endsWith(".txt"),
      );
    assert((await copies()).length === 2, "the policy's text and the other copy are there");
    await items.getByRole("button", { name: `Remove ${POLICY_FILE}` }).click();
    await items
      .getByRole("group", { name: `Remove ${POLICY_FILE}?` })
      .getByRole("button", { name: "Remove" })
      .click();
    await items
      .getByRole("button", { name: POLICY_FILE, exact: true })
      .waitFor({ state: "detached" });
    await waitFor(async () => (await copies()).length === 1, "the removed copy to go");
    await sendMessage(page, "E a política de compras?");
    await replies.filter({ hasText: "Não tenho mais esse arquivo." }).first().waitFor();
    await shot(page, "10-arquivo-removido.png");
    results.push('10 file removed → "Não tenho mais esse arquivo.": passed');

    // 12. A standing rule stated in the chat: a card, edited and added; only then it is a note.
    const contextFile = join(userData, "agent-context.json");
    const suggestion = page.getByRole("region", { name: `Add this to ${AGENT_NAME}'s context?` });
    await sendMessage(page, `A partir de agora: ${RULE}`);
    await suggestion.getByText(RULE).waitFor();
    await replies.filter({ hasText: "ela só vale se você aceitar" }).first().waitFor();
    assert((await items.getByText(RULE).count()) === 0, "a suggestion is not a note");
    await waitFor(async () => {
      const card = await suggestion.boundingBox();
      const composer = await page.locator(".composer-wrap").boundingBox();
      return Boolean(card && composer && card.y + card.height <= composer.y);
    }, "the card to be in view");
    await shot(page, "11-sugestao.png");
    await suggestion.getByRole("button", { name: "Edit" }).click();
    await suggestion.getByLabel("Note text").fill(EDITED_RULE);
    await suggestion.getByRole("button", { name: "Add to context" }).click();
    await items.getByText(EDITED_RULE).waitFor();
    await suggestion.waitFor({ state: "detached" });
    await sendMessage(page, CONTRACT_2);
    await replies.filter({ hasText: "• Revisão do contrato" }).first().waitFor();
    await shot(page, "12-sugestao-aceita.png");
    results.push("11 suggested rule edited, added and followed: passed");

    // 13. Another one is dismissed: nothing of it is kept.
    await sendMessage(page, `A partir de agora: ${DECLINED_RULE}`);
    await suggestion.getByText(DECLINED_RULE).waitFor();
    await suggestion.getByRole("button", { name: "Dismiss" }).click();
    await suggestion.waitFor({ state: "detached" });
    assert(
      !(await readFile(contextFile, "utf8")).includes(DECLINED_RULE),
      "a dismissed suggestion leaves nothing behind",
    );
    assert((await items.getByText(DECLINED_RULE).count()) === 0, "nor a note");
    results.push("12 suggested rule dismissed, nothing kept: passed");

    const codexLog = (await readFile(`${codexState}.log`, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const agentStart = codexLog.find((entry) => entry.method === "thread/start" && !entry.drafting);
    assert(agentStart?.model === "gpt-5.6-terra", "the agent runs on the chosen model");
    assert(
      codexLog.some((entry) => entry.method === "thread/inject_items" && entry.multa === true),
      "the edited prompt reached the Codex session",
    );
    for (const line of results) log(line);
    log(
      `codex: ${codexLog.filter((entry) => entry.method === "draft").length} drafting turns, ${
        codexLog.filter((entry) => entry.method === "turn/start").length
      } agent turns, agent model ${String(agentStart?.model)}`,
    );
  } catch (error) {
    if (appOutput.length) log(`app output:\n${appOutput.join("").slice(-4000)}`);
    throw error;
  } finally {
    await running?.close().catch(() => undefined);
    if (!process.env.OPENBOT_E2E_KEEP) await rm(root, { recursive: true, force: true });
    else log(`kept ${root}`);
  }
}

/**
 * As root, reruns this script as OPENBOT_E2E_USER under `xvfb-run -a` (Chromium's sandbox
 * refuses root), from a copy of the runtime that user can execute, then copies the screenshots.
 */
async function rerunAsUser(user: string): Promise<number> {
  const scratch = await mkdtemp(join(tmpdir(), "bastion-context-e2e-runner-"));
  const runtime = join(scratch, "bun");
  const shots = join(scratch, "shots");
  await copyFile(process.execPath, runtime);
  await chmod(runtime, 0o755);
  await mkdir(shots, { recursive: true });
  spawnSync("chown", ["-R", user, scratch]);
  await chmod(scratch, 0o755);
  const run = spawnSync(
    "runuser",
    [
      "-u",
      user,
      "--",
      "env",
      `PATH=${process.env.PATH ?? ""}`,
      ...(process.env.OPENBOT_E2E_KEEP ? [`OPENBOT_E2E_KEEP=1`] : []),
      "xvfb-run",
      "-a",
      runtime,
      join(ROOT, "scripts", "agent-context-e2e.ts"),
      shots,
    ],
    { stdio: "inherit", cwd: ROOT },
  );
  await mkdir(shotsDir, { recursive: true });
  await cp(shots, shotsDir, { recursive: true });
  await rm(scratch, { recursive: true, force: true });
  return run.status ?? 1;
}

const runAs = process.env.OPENBOT_E2E_USER;
if (process.getuid?.() === 0) {
  if (!runAs) {
    process.stderr.write(
      "context-e2e: run as a regular user (Chromium's sandbox refuses root), or set OPENBOT_E2E_USER=<user>.\n",
    );
    process.exit(1);
  }
  void rerunAsUser(runAs).then((status) => process.exit(status));
} else {
  void main().then(
    () => process.exit(0),
    (error) => {
      process.stderr.write(
        `context-e2e failed: ${error instanceof Error ? error.stack : String(error)}\n`,
      );
      process.exit(1);
    },
  );
}
