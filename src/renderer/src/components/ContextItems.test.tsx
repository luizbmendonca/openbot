import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentContextBoard, ContextNote } from "../../../shared/agent-context";
import { type AgentContextChange, createAgentContext } from "../agent-context";
import { ContextItems } from "./ContextItems";

const AT = "2026-12-27T10:00:00.000Z";
const LATER = "2026-12-27T11:00:00.000Z";

function note(id: string, title: string, text: string, updatedAt = AT): ContextNote {
  return { id, title, text, createdAt: AT, updatedAt };
}

let boards: Record<string, AgentContextBoard>;

function board(ownerId: string, notes: ContextNote[] = []): AgentContextBoard {
  return { conversationId: ownerId, ownerId, notes, files: [] };
}

beforeEach(() => {
  boards = {
    lia: board("lia", [
      note("n1", "Clientes", "O cliente é a Acme.", LATER),
      note("n2", "", "Sem título"),
    ]),
    rui: board("rui"),
  };
  Object.defineProperty(window, "openbot", {
    configurable: true,
    value: {
      agentContext: {
        get: vi.fn(async (id: string) => structuredClone(boards[id])),
        addNote: vi.fn(async () => undefined),
        updateNote: vi.fn(async () => undefined),
        remove: vi.fn(async () => undefined),
      },
    },
  });
});

const api = () => vi.mocked(window.openbot.agentContext);

function show(options: { settingUp?: boolean } = {}) {
  const [ownerId, setOwnerId] = createSignal("lia");
  const [change, setChange] = createSignal<AgentContextChange | null>(null);
  const [settingUp, setSettingUp] = createSignal(options.settingUp ?? false);
  render(() => {
    const context = createAgentContext({ conversationId: ownerId, ownerId, change });
    return <ContextItems ownerId={ownerId()} context={context} settingUp={settingUp()} />;
  });
  const changed = (id: string) => setChange({ type: "agent-context-changed", ownerId: id });
  return { setOwnerId, changed, setSettingUp };
}

const notes = () => screen.getByRole("region", { name: "Notes" });

describe("ContextItems notes", () => {
  it("lists the notes with their dates and how much of the limit they use", async () => {
    show();
    const items = await within(notes()).findAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent(/Clientes.*O cliente é a Acme\..*Added .* · Changed /);
    expect(items[1]).toHaveTextContent(/^Sem título.*Added /);
    expect(items[1]).not.toHaveTextContent("Changed");
    expect(notes()).toHaveTextContent("2 of 20 notes, 37 / 8,000 characters");
    expect(screen.getByText(/^Notes go with every message\./)).toBeInTheDocument();
  });

  it("adds and edits a note, and keeps the form with the reason when it is refused", async () => {
    const { changed } = show();
    await fireEvent.click(await screen.findByRole("button", { name: "Add note" }));
    const form = screen.getByRole("form", { name: "New note" });
    expect(within(form).getByRole("button", { name: "Save" })).toBeDisabled();
    await fireEvent.input(within(form).getByLabelText("Note text"), {
      target: { value: "Em tópicos" },
    });
    expect(form).toHaveTextContent("Title 0 / 80, text 10 / 2,000");
    api().addNote.mockRejectedValueOnce(
      new Error("Error invoking remote method 'x': AgentContextError: Too many notes."),
    );
    await fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("Too many notes.");
    expect(within(form).getByLabelText("Note text")).toHaveValue("Em tópicos");

    // A change of the list meanwhile leaves the form, and what is typed in it, alone.
    boards.lia?.notes.push(note("n3", "New", "Third"));
    changed("lia");
    await screen.findByText("Third");
    expect(screen.getByRole("form", { name: "New note" })).toBe(form);
    await fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(api().addNote).toHaveBeenLastCalledWith("lia", { title: "", text: "Em tópicos" });
    await waitFor(() => expect(form).not.toBeInTheDocument());

    await fireEvent.click(screen.getByRole("button", { name: "Edit Clientes" }));
    const edit = screen.getByRole("form", { name: "Edit note" });
    expect(within(edit).getByLabelText("Note title")).toHaveValue("Clientes");
    await fireEvent.input(within(edit).getByLabelText("Note text"), {
      target: { value: "É a Beta." },
    });
    await fireEvent.click(within(edit).getByRole("button", { name: "Save" }));
    expect(api().updateNote).toHaveBeenCalledWith("lia", "n1", {
      title: "Clientes",
      text: "É a Beta.",
    });
  });

  it("asks before it removes a note", async () => {
    show();
    await fireEvent.click(await screen.findByRole("button", { name: "Remove Clientes" }));
    const ask = screen.getByRole("group", { name: "Remove Clientes?" });
    await fireEvent.click(within(ask).getByRole("button", { name: "Keep" }));
    expect(api().remove).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole("button", { name: "Remove Clientes" }));
    await fireEvent.click(
      within(screen.getByRole("group", { name: "Remove Clientes?" })).getByRole("button", {
        name: "Remove",
      }),
    );
    expect(api().remove).toHaveBeenCalledWith("lia", "n1");
  });

  it("never carries a draft to another agent, nor shows one's notes for another", async () => {
    const { setOwnerId } = show();
    await fireEvent.click(await screen.findByRole("button", { name: "Add note" }));
    await fireEvent.input(screen.getByLabelText("Note text"), { target: { value: "For Lia" } });
    let answer: ((value: AgentContextBoard) => void) | undefined;
    api().get.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    setOwnerId("rui");
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
    expect(screen.queryByText("Sem título")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add note" })).toBeDisabled();
    // Back at Lia, Rui's late answer is discarded.
    setOwnerId("lia");
    await screen.findByText("Sem título");
    answer?.(board("rui", [note("n9", "", "Late")]));
    await Promise.resolve();
    expect(screen.queryByText("Late")).not.toBeInTheDocument();
    expect(screen.getByText("Sem título")).toBeInTheDocument();
  });

  it("reads again only for a change of the open conversation's context", async () => {
    const { changed } = show();
    await screen.findByText("Sem título");
    changed("rui");
    expect(api().get).toHaveBeenCalledTimes(1);
    changed("lia");
    expect(api().get).toHaveBeenCalledTimes(2);
  });

  it("changes nothing while the agent is being created, and shows a failed load", async () => {
    api().get.mockRejectedValueOnce(new Error("The saved notes are unreadable."));
    const { changed } = show({ settingUp: true });
    expect(await screen.findByRole("alert")).toHaveTextContent("The saved notes are unreadable.");
    changed("lia");
    await screen.findByText("Sem título");
    for (const button of screen.getAllByRole("button")) expect(button).toBeDisabled();
  });
});
