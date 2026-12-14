import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ResearchBoard, ResearchRun } from "../../../shared/research";
import { ResearchPanel } from "./ResearchPanel";
import { ResearchResultCard } from "./ResearchResult";

const BOTS = [
  { id: "chief", name: "Chief" },
  { id: "analyst", name: "Analyst" },
];

const PAGE_A = "https://fornecedor-a.example/precos";
const PAGE_B = "https://fornecedor-b.example/precos";
const PAGE_C = "https://fornecedor-c.example/precos";

function makeRun(patch: Partial<ResearchRun> = {}): ResearchRun {
  return {
    id: "run-1",
    botId: "chief",
    question: "Compare os preços dos fornecedores SYNTH",
    route: "ephemeral",
    executorBotId: "chief",
    reason: "comparar páginas longas",
    provider: "codex",
    model: "gpt-5.6-luna",
    childThreadId: "child-thread",
    childTurnId: "child-turn",
    status: "completed",
    pages: [
      {
        url: PAGE_A,
        state: "authorized",
        via: "message",
        title: "Fornecedor A",
        capturePath: "/tmp/capture-a.png",
      },
      { url: PAGE_B, state: "authorized", via: "message" },
    ],
    findings: [
      { claim: "A custa 10 por mês", url: PAGE_A, quote: "Plano básico: 10/mês", verified: true },
      { claim: "B custa 12 por mês", url: PAGE_B, quote: "Plano: 12/mês", verified: true },
    ],
    contradictions: [
      {
        topic: "Prazo de entrega",
        sides: [
          { claim: "A entrega em 2 dias", url: PAGE_A, quote: "2 dias úteis", verified: true },
          { claim: "B entrega em 5 dias", url: PAGE_B, quote: "5 dias", verified: true },
        ],
      },
    ],
    pending: ["Preço do fornecedor C sem fonte"],
    summary: "A é o mais barato.",
    transcript: [
      { at: "2026-12-14T12:00:00.000Z", kind: "tool", text: "read_page fornecedor-a" },
      { at: "2026-12-14T12:00:05.000Z", kind: "agent", text: "Comparando os dois planos." },
    ],
    deliveredMessageId: "message-research",
    createdAt: "2026-12-14T12:00:00.000Z",
    finishedAt: "2026-12-14T12:01:00.000Z",
    ...patch,
  };
}

function makeBoard(runs: ResearchRun[], revocations: Record<string, string[]> = {}): ResearchBoard {
  return { runs, revocations };
}

let current: ResearchBoard = makeBoard([]);

beforeEach(() => {
  current = makeBoard([]);
  Object.defineProperty(window, "openbot", {
    configurable: true,
    value: {
      research: {
        board: vi.fn(async () => current),
        approve: vi.fn(async () => makeRun()),
        deny: vi.fn(async () => makeRun()),
        revoke: vi.fn(async () => undefined),
        cancel: vi.fn(async () => makeRun({ status: "cancelled" })),
        openCapture: vi.fn(async () => undefined),
        openPage: vi.fn(async () => undefined),
      },
    },
  });
});

function renderPanel(initial: ResearchBoard | null, focusRunId: string | null = null) {
  const [board, setBoard] = createSignal<ResearchBoard | null>(initial);
  const onClose = vi.fn();
  render(() => (
    <ResearchPanel
      bots={BOTS}
      board={board()}
      botId="chief"
      focusRunId={focusRunId}
      onBoardChange={setBoard}
      onClose={onClose}
    />
  ));
  return { setBoard, onClose };
}

describe("ResearchResultCard", () => {
  it("renders the result sections from the live run", async () => {
    const onOpenResearch = vi.fn();
    render(() => (
      <ResearchResultCard
        runId="run-1"
        board={makeBoard([makeRun()])}
        fallback="texto entregue"
        onOpenResearch={onOpenResearch}
      />
    ));

    const card = screen.getByTestId("research-result-card");
    expect(within(card).getByTestId("research-status")).toHaveTextContent("concluída");
    expect(within(card).getByTestId("research-route")).toHaveTextContent(
      "Rota: auxiliar efêmero — porque comparar páginas longas",
    );
    const findings = within(card).getByRole("region", { name: "Achados" });
    expect(within(findings).getByText("A custa 10 por mês")).toBeInTheDocument();
    expect(within(findings).getByText("“Plano básico: 10/mês”")).toBeInTheDocument();
    expect(within(findings).getByText(`Fonte: ${PAGE_A}`)).toBeInTheDocument();
    const contradictions = within(card).getByRole("region", { name: "Contradições" });
    expect(within(contradictions).getByText("Prazo de entrega")).toBeInTheDocument();
    expect(within(contradictions).getByText(`Fonte: ${PAGE_B}`)).toBeInTheDocument();
    expect(within(card).getByRole("region", { name: "Pendências" })).toHaveTextContent(
      "Preço do fornecedor C sem fonte",
    );
    expect(within(card).queryByTestId("research-unsupported")).not.toBeInTheDocument();

    await fireEvent.click(within(findings).getByRole("button", { name: `Abrir página ${PAGE_A}` }));
    expect(window.openbot.research.openPage).toHaveBeenCalledWith(PAGE_A);
    await fireEvent.click(
      within(findings).getByRole("button", { name: `Abrir captura de ${PAGE_A}` }),
    );
    expect(window.openbot.research.openCapture).toHaveBeenCalledWith("run-1", PAGE_A);
    expect(
      within(findings).queryByRole("button", { name: `Abrir captura de ${PAGE_B}` }),
    ).not.toBeInTheDocument();
    await fireEvent.click(within(card).getByRole("button", { name: "Abrir pesquisa" }));
    expect(onOpenResearch).toHaveBeenCalledWith("run-1");
  });

  it("marks findings on a revoked page as não sustentado when the board changes", async () => {
    const [board, setBoard] = createSignal(makeBoard([makeRun()]));
    render(() => (
      <ResearchResultCard runId="run-1" board={board()} fallback="" onOpenResearch={() => {}} />
    ));
    expect(screen.queryByTestId("research-unsupported")).not.toBeInTheDocument();

    setBoard(makeBoard([makeRun()], { chief: [PAGE_B] }));

    const chips = await screen.findAllByTestId("research-unsupported");
    // The finding and the contradiction side from page B.
    expect(chips).toHaveLength(2);
    const findingB = screen.getByText("B custa 12 por mês").closest("li");
    expect(findingB).toHaveTextContent("não sustentado");
    expect(screen.getByText("A custa 10 por mês").closest("li")).not.toHaveTextContent(
      "não sustentado",
    );
  });

  it("marks an unverified finding as não sustentado", () => {
    const run = makeRun({
      findings: [{ claim: "C custa 9", url: PAGE_C, quote: "9", verified: false }],
      contradictions: [],
    });
    render(() => (
      <ResearchResultCard
        runId="run-1"
        board={makeBoard([run])}
        fallback=""
        onOpenResearch={() => {}}
      />
    ));
    expect(screen.getByTestId("research-unsupported")).toHaveTextContent("não sustentado");
  });

  it("falls back to the delivered text when the run is not on the board", () => {
    render(() => (
      <ResearchResultCard
        runId="missing"
        board={makeBoard([])}
        fallback="Resultado de pesquisa delegada"
        onOpenResearch={() => {}}
      />
    ));
    expect(screen.queryByTestId("research-result-card")).not.toBeInTheDocument();
    expect(screen.getByText("Resultado de pesquisa delegada")).toBeInTheDocument();
  });
});

describe("ResearchPanel", () => {
  it("loads the board and lists the selected agent's runs", async () => {
    current = makeBoard([
      makeRun(),
      makeRun({ id: "run-other", botId: "analyst", question: "Pergunta de outro agente" }),
    ]);
    renderPanel(null);

    expect(await screen.findByText("Compare os preços dos fornecedores SYNTH")).toBeInTheDocument();
    expect(screen.queryByText("Pergunta de outro agente")).not.toBeInTheDocument();
    await fireEvent.change(screen.getByRole("combobox", { name: "Agente" }), {
      target: { value: "analyst" },
    });
    expect(await screen.findByText("Pergunta de outro agente")).toBeInTheDocument();
  });

  it("approves and denies a page waiting for approval", async () => {
    const run = makeRun({
      status: "awaiting_approval",
      pages: [
        { url: PAGE_A, state: "authorized", via: "message" },
        { url: PAGE_C, state: "pending_approval", via: "approval", why: "tabela de preços" },
      ],
    });
    current = makeBoard([run]);
    renderPanel(current);

    expect(screen.getByTestId("research-status")).toHaveTextContent("aguardando aprovação");
    expect(screen.getByText("Motivo: tabela de preços")).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: `Aprovar ${PAGE_C}` }));
    await waitFor(() =>
      expect(window.openbot.research.approve).toHaveBeenCalledWith("run-1", PAGE_C),
    );
    await waitFor(() => expect(window.openbot.research.board).toHaveBeenCalledTimes(2));
    await fireEvent.click(screen.getByRole("button", { name: `Negar ${PAGE_C}` }));
    await waitFor(() => expect(window.openbot.research.deny).toHaveBeenCalledWith("run-1", PAGE_C));
    expect(screen.queryByRole("button", { name: `Aprovar ${PAGE_A}` })).not.toBeInTheDocument();
  });

  it("cancels a running research and hides cancel once it is final", async () => {
    const [board, setBoard] = createSignal<ResearchBoard | null>(
      makeBoard([makeRun({ status: "running" })]),
    );
    current = makeBoard([makeRun({ status: "running" })]);
    render(() => (
      <ResearchPanel
        bots={BOTS}
        board={board()}
        botId="chief"
        onBoardChange={setBoard}
        onClose={() => {}}
      />
    ));

    await fireEvent.click(
      screen.getByRole("button", {
        name: "Cancelar pesquisa Compare os preços dos fornecedores SYNTH",
      }),
    );
    await waitFor(() => expect(window.openbot.research.cancel).toHaveBeenCalledWith("run-1"));

    setBoard(makeBoard([makeRun({ status: "cancelled" })]));
    expect(await screen.findByText("cancelada")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Cancelar pesquisa/ })).not.toBeInTheDocument();
  });

  it("revokes an authorized page for the agent", async () => {
    current = makeBoard([makeRun()]);
    const { setBoard } = renderPanel(current);

    await fireEvent.click(screen.getByRole("button", { name: `Revogar ${PAGE_B}` }));
    await waitFor(() =>
      expect(window.openbot.research.revoke).toHaveBeenCalledWith("chief", PAGE_B),
    );

    setBoard(makeBoard([makeRun()], { chief: [PAGE_B] }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: `Revogar ${PAGE_B}` })).not.toBeInTheDocument(),
    );
    expect(screen.getByText("revogada")).toBeInTheDocument();
    expect(screen.getByText("B custa 12 por mês").closest("li")).toHaveTextContent(
      "não sustentado",
    );
  });

  it("shows the child session transcript", async () => {
    current = makeBoard([makeRun()]);
    renderPanel(current);

    expect(screen.queryByTestId("research-transcript")).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", {
      name: "Sessão filha de Compare os preços dos fornecedores SYNTH",
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await fireEvent.click(toggle);
    const transcript = screen.getByTestId("research-transcript");
    expect(transcript).toHaveTextContent("read_page fornecedor-a");
    expect(transcript).toHaveTextContent("Comparando os dois planos.");
  });

  it("opens the focused run's agent with its child session expanded", async () => {
    current = makeBoard([
      makeRun({ id: "run-analyst", botId: "analyst", question: "Pergunta do analista" }),
    ]);
    renderPanel(current, "run-analyst");

    expect(screen.getByRole("combobox", { name: "Agente" })).toHaveValue("analyst");
    expect(screen.getByText("Pergunta do analista")).toBeInTheDocument();
    expect(screen.getByTestId("research-transcript")).toBeInTheDocument();
  });

  it("updates when a new board is pushed", async () => {
    current = makeBoard([]);
    const { setBoard } = renderPanel(current);
    expect(await screen.findByText("Nenhuma pesquisa deste agente.")).toBeInTheDocument();

    setBoard(makeBoard([makeRun({ status: "running", findings: [], contradictions: [] })]));
    expect(await screen.findByText("em andamento")).toBeInTheDocument();

    setBoard(makeBoard([makeRun()]));
    expect(await screen.findByText("concluída")).toBeInTheDocument();
    expect(screen.getByText("A custa 10 por mês")).toBeInTheDocument();
    expect(window.openbot.research.board).toHaveBeenCalledTimes(1);
  });

  it("closes", async () => {
    const { onClose } = renderPanel(makeBoard([]));
    await fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
