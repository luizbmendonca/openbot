import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryUpkeepView } from "../../../shared/ipc";
import { ContextTab } from "./ContextTab";
import { MemoryUpkeep } from "./MemoryUpkeep";

const VIEW: MemoryUpkeepView = {
  usable: true,
  enabled: true,
  notes: false,
  dailyLimitTokens: 100_000,
  limits: [50_000, 100_000, 200_000, 500_000],
  usedTokens: 23_400,
  estimated: false,
  agentTokens: 8_100,
  agentEstimated: false,
  limitReached: false,
  working: null,
};
const SWITCH = "Name past jobs in the background";
const NOTES = "Also add notes in the background";
const UNUSABLE = "Today's use could not be read, so nothing runs in the background.";
const REACHED = "What is left of today's limit is too little for more notes. They go on tomorrow.";
const TOO_OLD =
  "Not running for agents on Codex: it needs Codex CLI 0.150.0 or newer, and Bastion is using 0.144.1. Update Codex CLI and open Bastion again. What is said until then is not sent later.";
const TOO_OLD_VIEW = {
  reason: "codex_version",
  version: "0.144.1",
  minimum: "0.150.0",
} as const;
const WORKING = { botId: "sales", name: "Sales" };

const getMemoryUpkeep = vi.fn<(botId: string) => Promise<MemoryUpkeepView>>();
const updateMemoryUpkeep = vi.fn<(input: unknown) => Promise<MemoryUpkeepView>>();

/** An answer that comes when the test says so. */
function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

/** Lets every answer that has arrived reach the screen. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

function show(options: { thread?: boolean } = {}) {
  const [botId, setBotId] = createSignal("chief");
  const [revision, setRevision] = createSignal(0);
  render(() => <MemoryUpkeep botId={botId()} thread={options.thread} revision={revision()} />);
  return { setBotId, changed: () => setRevision((current) => current + 1) };
}

/** The section's lines about today, in order: use, this agent's part, state. */
const today = () =>
  [...document.querySelectorAll(".memory-upkeep-use, .memory-upkeep-state")].map(
    (line) => line.textContent,
  );
const upkeepSwitch = () => screen.getByRole("switch", { name: SWITCH });
const notesSwitch = () => screen.getByRole("switch", { name: NOTES });
const limit = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Daily limit" });

beforeEach(() => {
  getMemoryUpkeep.mockReset().mockResolvedValue(VIEW);
  updateMemoryUpkeep.mockReset().mockResolvedValue(VIEW);
  Object.defineProperty(window, "openbot", {
    configurable: true,
    value: { agent: { getMemoryUpkeep, updateMemoryUpkeep } },
  });
});

describe("MemoryUpkeep", () => {
  it("says what it is, with the two switches and the daily limit", async () => {
    show();
    const section = screen.getByRole("region", { name: "Memory upkeep" });
    expect(await screen.findByRole("switch", { name: SWITCH })).toBeChecked();
    expect(section.querySelector(".memory-upkeep-intro")).toHaveTextContent(
      /^What Bastion may do in the background, for all your agents and threads\. Bastion wrote nothing in the prompt above\.$/,
    );
    expect(within(section).getByText(SWITCH)).toBeInTheDocument();
    expect(upkeepSwitch()).toHaveAccessibleDescription(
      "While an agent is idle, Bastion sends excerpts of the jobs it did to a small model of the agent's provider, to give each a title, a group and what you said of the result.",
    );
    expect(within(section).getByText(NOTES)).toBeInTheDocument();
    expect(notesSwitch()).toHaveAccessibleDescription(
      "While an agent is idle, Bastion sends what you and the agent said since the last time to a small model of the agent's provider, which proposes notes for the notebook. What was said while this was off is not sent.",
    );
    // A new profile: jobs are named, and no notes are added.
    expect(notesSwitch()).not.toBeChecked();
    expect(notesSwitch()).toBeEnabled();
    expect(
      within(section).getByText(
        "Notes you ask an agent for, and the memories of its jobs, work with both off.",
      ),
    ).toBeInTheDocument();
    expect(limit()).toHaveValue("100000");
    expect([...limit().options].map((option) => option.textContent)).toEqual([
      "50,000 tokens a day",
      "100,000 tokens a day",
      "200,000 tokens a day",
      "500,000 tokens a day",
    ]);
    expect(getMemoryUpkeep.mock.calls).toEqual([["chief"]]);
  });

  const agentLine = "This agent today: 8,100 tokens";
  const totalLine = "Used today: 23,400 of 100,000 tokens";
  it.each<[string, Partial<MemoryUpkeepView>, string[]]>([
    ["reported use", {}, [totalLine, agentLine]],
    [
      "an estimate of this agent's",
      { estimated: true, agentEstimated: true },
      [
        "Used today: about 23,400 of 100,000 tokens (estimated: a provider did not report its use)",
        "This agent today: about 8,100 tokens",
      ],
    ],
    [
      "an estimate of another agent's",
      { estimated: true },
      [
        "Used today: about 23,400 of 100,000 tokens (estimated: a provider did not report its use)",
        agentLine,
      ],
    ],
    [
      "nothing used",
      { usedTokens: 0, agentTokens: 0 },
      ["Used today: 0 of 100,000 tokens", "This agent today: 0 tokens"],
    ],
    [
      "an estimate of very little",
      { usedTokens: 7, agentTokens: 7, estimated: true, agentEstimated: true },
      [
        "Used today: about 7 of 100,000 tokens (estimated: a provider did not report its use)",
        "This agent today: about 7 tokens",
      ],
    ],
    [
      "more than the limit",
      { usedTokens: 1_234_567, dailyLimitTokens: 50_000, limitReached: true },
      ["Used today: 1,234,567 of 50,000 tokens", agentLine, REACHED],
    ],
    ["off", { enabled: false }, [totalLine, agentLine, "Off."]],
    ["the limit reached", { limitReached: true }, [totalLine, agentLine, REACHED]],
    ["working", { working: WORKING }, [totalLine, agentLine, "Working on Sales now."]],
    [
      "off before the others",
      { enabled: false, working: WORKING, limitReached: true },
      [totalLine, agentLine, "Off."],
    ],
    [
      "working before the limit",
      { working: WORKING, limitReached: true },
      [totalLine, agentLine, "Working on Sales now."],
    ],
    ["a Codex that is too old", { blocked: TOO_OLD_VIEW }, [totalLine, agentLine, TOO_OLD]],
    [
      "a Codex that is too old, of a version nobody knows",
      { blocked: { ...TOO_OLD_VIEW, version: null } },
      [
        totalLine,
        agentLine,
        "Not running for agents on Codex: it needs Codex CLI 0.150.0 or newer. Update Codex CLI and open Bastion again. What is said until then is not sent later.",
      ],
    ],
    [
      "a server that is still on",
      { blocked: { reason: "codex_servers" } },
      [
        totalLine,
        agentLine,
        "Waiting: Codex still has an MCP server on for these requests, so nothing is sent. Bastion tries again every few minutes.",
      ],
    ],
    [
      "a Codex that does not answer",
      { blocked: { reason: "codex_unanswered" } },
      [
        totalLine,
        agentLine,
        "Waiting: Codex did not confirm that your MCP servers are off for these requests, so nothing is sent. Bastion tries again every few minutes.",
      ],
    ],
    [
      "a folder that could not be made",
      { blocked: { reason: "codex_folder" } },
      [
        totalLine,
        agentLine,
        "Waiting: Bastion could not make the empty folder these requests run in, so nothing is sent. It tries again every few minutes.",
      ],
    ],
    [
      "off before why it could not run",
      { enabled: false, blocked: TOO_OLD_VIEW },
      [totalLine, agentLine, "Off."],
    ],
    [
      "why it cannot run before the others",
      { blocked: TOO_OLD_VIEW, working: WORKING, limitReached: true },
      [totalLine, agentLine, TOO_OLD],
    ],
  ])("tells %s", async (_, patch, lines) => {
    getMemoryUpkeep.mockResolvedValue({ ...VIEW, ...patch });
    show();
    await waitFor(() => expect(today()).toEqual(lines));
    expect(upkeepSwitch()).toHaveAttribute("aria-checked", String(patch.enabled ?? true));
    expect(limit()).toHaveValue(String(patch.dailyLimitTokens ?? 100_000));
  });

  it("speaks of the thread in a thread", async () => {
    show({ thread: true });
    expect(await screen.findByText("This thread today: 8,100 tokens")).toBeInTheDocument();
    expect(screen.queryByText(/This agent today/)).not.toBeInTheDocument();
  });

  it("only says that nothing runs when today's use cannot be read", async () => {
    getMemoryUpkeep.mockResolvedValue({
      ...VIEW,
      usable: false,
      limitReached: true,
      working: WORKING,
      blocked: TOO_OLD_VIEW,
    });
    show();
    await waitFor(() => expect(today()).toEqual([UNUSABLE]));
    expect(upkeepSwitch()).toBeDisabled();
    expect(notesSwitch()).toBeDisabled();
    expect(limit()).toBeDisabled();
  });

  it("switches off with the agent's id and shows the answer", async () => {
    show();
    await screen.findByText(totalLine);
    updateMemoryUpkeep.mockResolvedValue({ ...VIEW, enabled: false, usedTokens: 23_500 });
    upkeepSwitch().focus();
    await fireEvent.click(upkeepSwitch());
    await waitFor(() =>
      expect(today()).toEqual(["Used today: 23,500 of 100,000 tokens", agentLine, "Off."]),
    );
    expect(updateMemoryUpkeep.mock.calls).toEqual([[{ enabled: false, botId: "chief" }]]);
    expect(upkeepSwitch()).not.toBeChecked();
    expect(upkeepSwitch()).toHaveFocus();
  });

  it("switches notes on by themselves, and off again", async () => {
    show();
    await screen.findByText(totalLine);
    updateMemoryUpkeep.mockResolvedValueOnce({ ...VIEW, notes: true });
    await fireEvent.click(notesSwitch());
    expect(notesSwitch()).toBeChecked();
    await settle();
    expect(notesSwitch()).toBeChecked();
    expect(upkeepSwitch()).toBeChecked();
    updateMemoryUpkeep.mockResolvedValueOnce(VIEW);
    await fireEvent.click(notesSwitch());
    await settle();
    expect(notesSwitch()).not.toBeChecked();
    expect(updateMemoryUpkeep.mock.calls).toEqual([
      [{ notes: true, botId: "chief" }],
      [{ notes: false, botId: "chief" }],
    ]);
  });

  it("shows notes as off, and lets nobody change them, while the first switch is off", async () => {
    getMemoryUpkeep.mockResolvedValue({ ...VIEW, notes: true });
    show();
    await screen.findByText(totalLine);
    expect(notesSwitch()).toBeChecked();
    updateMemoryUpkeep.mockResolvedValueOnce({ ...VIEW, notes: true, enabled: false });
    await fireEvent.click(upkeepSwitch());
    // At once, before the answer.
    expect(notesSwitch()).not.toBeChecked();
    expect(notesSwitch()).toBeDisabled();
    await screen.findByText("Off.");
    expect(notesSwitch()).not.toBeChecked();
    expect(notesSwitch()).toBeDisabled();
    // What was chosen for them was kept.
    updateMemoryUpkeep.mockResolvedValueOnce({ ...VIEW, notes: true });
    await fireEvent.click(upkeepSwitch());
    await settle();
    expect(notesSwitch()).toBeChecked();
    expect(notesSwitch()).toBeEnabled();
    expect(updateMemoryUpkeep.mock.calls).toEqual([
      [{ enabled: false, botId: "chief" }],
      [{ enabled: true, botId: "chief" }],
    ]);
  });

  it("changes the daily limit with the agent's id and shows the answer", async () => {
    show();
    await screen.findByText(totalLine);
    updateMemoryUpkeep.mockResolvedValue({ ...VIEW, dailyLimitTokens: 200_000 });
    await fireEvent.change(limit(), { target: { value: "200000" } });
    expect(await screen.findByText("Used today: 23,400 of 200,000 tokens")).toBeInTheDocument();
    expect(updateMemoryUpkeep.mock.calls).toEqual([
      [{ dailyLimitTokens: 200_000, botId: "chief" }],
    ]);
    expect(limit()).toHaveValue("200000");
  });

  it("puts the switch and the select back when a change could not be kept", async () => {
    show();
    await screen.findByText(totalLine);
    const refused = () =>
      Promise.reject(
        new Error("Error invoking remote method 'agent:update-memory-upkeep': Error: Disk full."),
      );
    updateMemoryUpkeep.mockImplementation(refused);
    await fireEvent.click(upkeepSwitch());
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Disk full\.$/);
    expect(upkeepSwitch()).toBeChecked();

    const save = held<MemoryUpkeepView>();
    updateMemoryUpkeep.mockReturnValue(save.promise);
    await fireEvent.change(limit(), { target: { value: "500000" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(limit()).toHaveValue("500000");
    // The limit in force is the kept one until the answer says otherwise.
    expect(today()).toEqual([totalLine, agentLine]);
    save.reject(new Error(""));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save the change.");
    expect(limit()).toHaveValue("100000");
  });

  it("asks again after a refusal, and says when the file cannot be used any more", async () => {
    show();
    await screen.findByText(totalLine);
    updateMemoryUpkeep.mockRejectedValue(new Error("The memory upkeep file cannot be used."));
    getMemoryUpkeep.mockResolvedValue({ ...VIEW, usable: false, enabled: false });
    await fireEvent.click(upkeepSwitch());
    await waitFor(() => expect(today()).toEqual([UNUSABLE]));
    expect(upkeepSwitch()).toBeDisabled();
    // The one line says it all.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the error of a change through an event, until the next change", async () => {
    const { changed } = show();
    await screen.findByText(totalLine);
    updateMemoryUpkeep.mockRejectedValueOnce(new Error("Disk full."));
    await fireEvent.click(upkeepSwitch());
    await screen.findByRole("alert");
    changed();
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("Disk full.");
    await fireEvent.click(upkeepSwitch());
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("forgets the error of a change when another agent is opened", async () => {
    const { setBotId } = show();
    await screen.findByText(totalLine);
    updateMemoryUpkeep.mockRejectedValueOnce(new Error("Disk full."));
    await fireEvent.click(upkeepSwitch());
    expect(await screen.findByRole("alert")).toHaveTextContent("Disk full.");
    setBotId("sales");
    await settle();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    setBotId("chief");
    await settle();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says when today's use could not be asked for, and forgets it at the next answer", async () => {
    getMemoryUpkeep.mockRejectedValueOnce(new Error(""));
    const { changed } = show();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not read today's use.");
    expect(today()).toEqual([]);
    changed();
    expect(await screen.findByText(totalLine)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows an event's news during a save without moving the control", async () => {
    const { changed } = show();
    await screen.findByText(totalLine);
    const save = held<MemoryUpkeepView>();
    updateMemoryUpkeep.mockReturnValue(save.promise);
    await fireEvent.click(upkeepSwitch());
    getMemoryUpkeep.mockResolvedValue({ ...VIEW, usedTokens: 30_000 });
    changed();
    expect(await screen.findByText("Used today: 30,000 of 100,000 tokens")).toBeInTheDocument();
    expect(upkeepSwitch()).not.toBeChecked();
    save.resolve({ ...VIEW, enabled: false, usedTokens: 30_000 });
    expect(await screen.findByText("Off.")).toBeInTheDocument();
    expect(upkeepSwitch()).not.toBeChecked();
  });

  it("reads again after a save when a reading began during it", async () => {
    const { changed } = show();
    await screen.findByText(totalLine);
    const save = held<MemoryUpkeepView>();
    const early = held<MemoryUpkeepView>();
    updateMemoryUpkeep.mockReturnValue(save.promise);
    await fireEvent.click(upkeepSwitch());
    getMemoryUpkeep.mockReturnValueOnce(early.promise);
    changed();
    getMemoryUpkeep.mockResolvedValue({ ...VIEW, enabled: false });
    save.resolve({ ...VIEW, enabled: false });
    await screen.findByText("Off.");
    // What the early reading saw was before the change.
    early.resolve(VIEW);
    await settle();
    expect(upkeepSwitch()).not.toBeChecked();
    expect(screen.getByText("Off.")).toBeInTheDocument();
    expect(getMemoryUpkeep).toHaveBeenCalledTimes(3);
  });

  it("shows the last of two quick changes while the first one is answered", async () => {
    show();
    await screen.findByText(totalLine);
    const first = held<MemoryUpkeepView>();
    const second = held<MemoryUpkeepView>();
    updateMemoryUpkeep.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await fireEvent.click(upkeepSwitch());
    await fireEvent.click(upkeepSwitch());
    first.resolve({ ...VIEW, enabled: false });
    await settle();
    expect(upkeepSwitch()).toBeChecked();
    second.resolve(VIEW);
    await settle();
    expect(upkeepSwitch()).toBeChecked();
    expect(updateMemoryUpkeep.mock.calls).toEqual([
      [{ enabled: false, botId: "chief" }],
      [{ enabled: true, botId: "chief" }],
    ]);
  });

  it("keeps the newest change's answer when an older one arrives after it", async () => {
    show();
    await screen.findByText(totalLine);
    const first = held<MemoryUpkeepView>();
    const second = held<MemoryUpkeepView>();
    updateMemoryUpkeep.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await fireEvent.click(upkeepSwitch());
    await fireEvent.change(limit(), { target: { value: "200000" } });
    second.resolve({ ...VIEW, enabled: false, dailyLimitTokens: 200_000 });
    const shown = ["Used today: 23,400 of 200,000 tokens", agentLine, "Off."];
    await waitFor(() => expect(today()).toEqual(shown));
    first.resolve({ ...VIEW, enabled: false });
    await settle();
    expect(today()).toEqual(shown);
    expect(limit()).toHaveValue("200000");
  });

  it("keeps the answer to a change when the one after it is refused", async () => {
    show();
    await screen.findByText(totalLine);
    const first = held<MemoryUpkeepView>();
    const second = held<MemoryUpkeepView>();
    updateMemoryUpkeep.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    // Asking again gives no answer: only the first change's tells the state in force.
    getMemoryUpkeep.mockReturnValue(held<MemoryUpkeepView>().promise);
    await fireEvent.click(upkeepSwitch());
    await fireEvent.change(limit(), { target: { value: "200000" } });
    first.resolve({ ...VIEW, enabled: false });
    second.reject(new Error("Disk full."));
    expect(await screen.findByRole("alert")).toHaveTextContent("Disk full.");
    expect(today()).toEqual([totalLine, agentLine, "Off."]);
    expect(upkeepSwitch()).not.toBeChecked();
    expect(limit()).toHaveValue("100000");
  });

  it("shows only the latest reading when answers arrive out of order", async () => {
    const { changed } = show();
    await screen.findByText(totalLine);
    const older = held<MemoryUpkeepView>();
    getMemoryUpkeep
      .mockReturnValueOnce(older.promise)
      .mockResolvedValueOnce({ ...VIEW, usedTokens: 50_000 });
    changed();
    changed();
    expect(await screen.findByText("Used today: 50,000 of 100,000 tokens")).toBeInTheDocument();
    older.resolve({ ...VIEW, usedTokens: 40_000 });
    await settle();
    expect(today()[0]).toBe("Used today: 50,000 of 100,000 tokens");
  });

  it("shows the same total for two agents, each with its own part", async () => {
    getMemoryUpkeep.mockImplementation(async (id) => ({
      ...VIEW,
      agentTokens: id === "chief" ? 8_100 : 15_300,
    }));
    const { setBotId } = show();
    await waitFor(() => expect(today()).toEqual([totalLine, agentLine]));
    const answer = held<MemoryUpkeepView>();
    getMemoryUpkeep.mockReturnValueOnce(answer.promise);
    setBotId("sales");
    // The total is everybody's and stays; the other agent's part is never shown as this one's.
    expect(today()).toEqual([totalLine]);
    answer.resolve({ ...VIEW, agentTokens: 15_300 });
    await waitFor(() => expect(today()).toEqual([totalLine, "This agent today: 15,300 tokens"]));
    setBotId("chief");
    await waitFor(() => expect(today()).toEqual([totalLine, agentLine]));
  });

  it.each([
    [
      "kept",
      (save: ReturnType<typeof held<MemoryUpkeepView>>) =>
        save.resolve({ ...VIEW, agentTokens: 1 }),
    ],
    ["refused", (save: ReturnType<typeof held<MemoryUpkeepView>>) => save.reject(new Error("No."))],
  ])("ignores the answer to a change %s after the agent changed", async (_, finish) => {
    const { setBotId } = show();
    await screen.findByText(totalLine);
    const save = held<MemoryUpkeepView>();
    updateMemoryUpkeep.mockReturnValue(save.promise);
    await fireEvent.click(upkeepSwitch());
    const now = { ...VIEW, usedTokens: 60_000, agentTokens: 15_300 };
    getMemoryUpkeep.mockResolvedValue(now);
    const shown = ["Used today: 60,000 of 100,000 tokens", "This agent today: 15,300 tokens"];
    setBotId("sales");
    await waitFor(() => expect(today()).toEqual(shown));
    expect(upkeepSwitch()).toBeChecked();
    finish(save);
    await settle();
    expect(today()).toEqual(shown);
    expect(upkeepSwitch()).toBeChecked();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("MemoryUpkeep in the Context tab", () => {
  it("stands below the prompt's hint, and is hidden while the agent is being set up", async () => {
    const [settingUp, setSettingUp] = createSignal(true);
    render(() => (
      <ContextTab
        botId="chief"
        upkeepBotId="chief"
        prompt="Coordinates work"
        updatedAt={null}
        settingUp={settingUp()}
        onSave={async () => undefined}
      />
    ));
    expect(screen.queryByText("Memory upkeep")).not.toBeInTheDocument();
    expect(getMemoryUpkeep).not.toHaveBeenCalled();
    setSettingUp(false);
    const section = await screen.findByRole("region", { name: "Memory upkeep" });
    expect(section.previousElementSibling).toHaveTextContent(
      "Sent to the agent with every message. Changes apply from the next message.",
    );
  });
});
