import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ResearchBoard, ResearchRun } from "../../../shared/research";
import { pendingApprovals, ResearchApprovalNotice } from "./ResearchApprovalNotice";

const PAGE_A = "https://fornecedor-a.example/precos";
const PAGE_D = "https://fornecedor-d.example/precos";
const PAGE_E = "https://fornecedor-e.example/precos";

function makeRun(patch: Partial<ResearchRun> = {}): ResearchRun {
  return {
    id: "run-1",
    botId: "chief",
    question: "Compare os fornecedores",
    route: "ephemeral",
    executorBotId: "chief",
    reason: "páginas longas",
    provider: "codex",
    model: "gpt-5.6-luna",
    childThreadId: "child",
    childTurnId: "turn",
    status: "running",
    pages: [
      { url: PAGE_A, state: "authorized", via: "message" },
      { url: PAGE_D, state: "pending_approval", via: "approval", why: "quarto fornecedor" },
    ],
    findings: [],
    contradictions: [],
    pending: [],
    transcript: [],
    deliveredMessageId: null,
    createdAt: "2026-12-14T12:00:00.000Z",
    ...patch,
  };
}

const board = (runs: ResearchRun[]): ResearchBoard => ({ runs, revocations: {} });

let research: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  research = {
    approve: vi.fn(async () => makeRun()),
    deny: vi.fn(async () => makeRun()),
  };
  Object.defineProperty(window, "openbot", { configurable: true, value: { research } });
});

describe("pendingApprovals", () => {
  it("lists pending pages only for active runs of the open agent", () => {
    const runs = [
      makeRun(),
      makeRun({ id: "other-bot", botId: "analyst" }),
      makeRun({ id: "finished", status: "partial" }),
      makeRun({
        id: "waiting",
        status: "awaiting_approval",
        pages: [{ url: PAGE_E, state: "pending_approval", via: "approval" }],
      }),
    ];
    expect(
      pendingApprovals(board(runs), "chief").map((item) => [item.run.id, item.page.url]),
    ).toEqual([
      ["run-1", PAGE_D],
      ["waiting", PAGE_E],
    ]);
    expect(pendingApprovals(board(runs), undefined)).toEqual([]);
    expect(pendingApprovals(null, "chief")).toEqual([]);
  });
});

describe("ResearchApprovalNotice", () => {
  it("shows pending pages with the child's reason and approves, denies and opens research", async () => {
    const onOpenResearch = vi.fn();
    const [current, setCurrent] = createSignal<ResearchBoard | null>(board([makeRun()]));
    render(() => (
      <ResearchApprovalNotice board={current()} botId="chief" onOpenResearch={onOpenResearch} />
    ));
    const notice = screen.getByRole("region", { name: "Research approval" });
    expect(notice).toHaveAttribute("data-testid", "research-approval-notice");
    expect(within(notice).getByText(PAGE_D)).toBeInTheDocument();
    expect(within(notice).getByText("Reason: quarto fornecedor")).toBeInTheDocument();
    expect(within(notice).queryByText(PAGE_A)).not.toBeInTheDocument();

    await fireEvent.click(within(notice).getByRole("button", { name: `Approve ${PAGE_D}` }));
    await waitFor(() => expect(research.approve).toHaveBeenCalledWith("run-1", PAGE_D));
    await fireEvent.click(within(notice).getByRole("button", { name: `Deny ${PAGE_D}` }));
    await waitFor(() => expect(research.deny).toHaveBeenCalledWith("run-1", PAGE_D));
    await fireEvent.click(within(notice).getByRole("button", { name: "Open research" }));
    expect(onOpenResearch).toHaveBeenCalledWith("run-1");

    // The board moves on: the page is authorized and the notice goes away.
    setCurrent(
      board([
        makeRun({
          pages: [
            { url: PAGE_A, state: "authorized", via: "message" },
            { url: PAGE_D, state: "authorized", via: "approval" },
          ],
        }),
      ]),
    );
    expect(screen.queryByTestId("research-approval-notice")).not.toBeInTheDocument();
  });

  it("stays hidden for another agent's conversation", () => {
    render(() => (
      <ResearchApprovalNotice
        board={board([makeRun()])}
        botId="analyst"
        onOpenResearch={() => {}}
      />
    ));
    expect(screen.queryByTestId("research-approval-notice")).not.toBeInTheDocument();
  });

  it("shows the error when a decision fails", async () => {
    research.approve = vi.fn(async () => {
      throw new Error("This research is no longer active.");
    });
    render(() => (
      <ResearchApprovalNotice board={board([makeRun()])} botId="chief" onOpenResearch={() => {}} />
    ));
    await fireEvent.click(screen.getByRole("button", { name: `Approve ${PAGE_D}` }));
    expect(await screen.findByRole("alert")).toHaveTextContent("no longer active");
  });
});
