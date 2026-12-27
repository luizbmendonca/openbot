import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AgentContextBoard,
  type ContextFile,
  type ContextNote,
  MEGABYTE,
} from "../../../shared/agent-context";
import { type AgentContextChange, createAgentContext } from "../agent-context";
import { ContextDropZone, ContextItems } from "./ContextItems";

const AT = "2026-12-27T10:00:00.000Z";
const LATER = "2026-12-27T11:00:00.000Z";

function note(id: string, title: string, text: string, updatedAt = AT): ContextNote {
  return { id, title, text, createdAt: AT, updatedAt };
}

let boards: Record<string, AgentContextBoard>;

function board(ownerId: string, notes: ContextNote[] = []): AgentContextBoard {
  return { conversationId: ownerId, ownerId, notes, files: [], suggestions: [] };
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
        chooseFiles: vi.fn(async () => ({ added: [], refused: [] })),
        addFiles: vi.fn(async () => ({ added: [], refused: [] })),
        describeFile: vi.fn(async () => undefined),
        openFile: vi.fn(async () => undefined),
      },
    },
  });
});

const api = () => vi.mocked(window.openbot.agentContext);

function show(options: { settingUp?: boolean } = {}) {
  const onEnter = vi.fn();
  const [ownerId, setOwnerId] = createSignal("lia");
  const [change, setChange] = createSignal<AgentContextChange | null>(null);
  const [settingUp, setSettingUp] = createSignal(options.settingUp ?? false);
  render(() => {
    const context = createAgentContext({ conversationId: ownerId, ownerId, change });
    return (
      <ContextDropZone context={context} settingUp={settingUp()} onEnter={onEnter}>
        <ContextItems ownerId={ownerId()} context={context} settingUp={settingUp()} />
      </ContextDropZone>
    );
  });
  const changed = (id: string) => setChange({ type: "agent-context-changed", ownerId: id });
  return { setOwnerId, changed, setSettingUp, onEnter };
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

  it("lets nothing replace an open form, nor what is typed in it", async () => {
    boards.lia?.files.push(file("f1", "politica.pdf"));
    const { changed } = show();
    await fireEvent.click(await screen.findByRole("button", { name: "Add note" }));
    const text = screen.getByLabelText("Note text");
    await fireEvent.input(text, { target: { value: "Draft" } });
    const others = ["Add note", "Edit Clientes", "Remove Clientes", "Edit politica.pdf"];
    for (const name of others) {
      const button = screen.getByRole("button", { name });
      expect(button).toBeDisabled();
      await fireEvent.click(button);
    }
    expect(screen.getByLabelText("Note text")).toBe(text);
    expect(text).toHaveValue("Draft");
    await fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    for (const name of others) expect(screen.getByRole("button", { name })).toBeEnabled();

    // A form whose note is gone holds nothing back.
    await fireEvent.click(screen.getByRole("button", { name: "Edit Clientes" }));
    expect(screen.getByRole("button", { name: "Add note" })).toBeDisabled();
    boards.lia?.notes.shift();
    changed("lia");
    await waitFor(() => expect(screen.getByRole("button", { name: "Add note" })).toBeEnabled());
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

function file(id: string, name: string, extra: Partial<ContextFile> = {}): ContextFile {
  return {
    id,
    name,
    size: MEGABYTE,
    mimeType: "application/pdf",
    description: "",
    createdAt: AT,
    updatedAt: AT,
    ...extra,
  };
}

describe("ContextItems files", () => {
  const files = () => screen.getByRole("region", { name: "Files" });

  beforeEach(() => {
    boards.lia?.files.push(
      file("f1", "politica.pdf", { description: "Compras 2026", size: 1.1 * MEGABYTE }),
      file("f2", "lost.png", { missing: true }),
    );
  });

  it("lists the files, opens one, and says when a copy is missing", async () => {
    show();
    const items = await within(files()).findAllByRole("listitem");
    expect(files()).toHaveTextContent("2 of 20 files, 2.1 MB / 100 MB, up to 25 MB each");
    expect(items[0]).toHaveTextContent(/politica\.pdf.*Compras 2026.*1\.1 MB · Added /);
    expect(items[1]).toHaveTextContent("The copy is missing. Remove it and add the file again.");
    expect(within(items[1] as HTMLElement).queryByTitle("Open lost.png")).not.toBeInTheDocument();
    api().openFile.mockRejectedValueOnce(new Error("No app opens it."));
    await fireEvent.click(screen.getByRole("button", { name: "politica.pdf" }));
    expect(api().openFile).toHaveBeenCalledWith("lia", "f1");
    expect(await screen.findByRole("alert")).toHaveTextContent("No app opens it.");
  });

  it("describes and removes a file", async () => {
    show();
    await fireEvent.click(await screen.findByRole("button", { name: "Edit politica.pdf" }));
    const form = screen.getByRole("form", { name: "Describe politica.pdf" });
    const field = within(form).getByLabelText("File description");
    expect(field).toHaveValue("Compras 2026");
    await fireEvent.input(field, { target: { value: "Compras" } });
    await fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(api().describeFile).toHaveBeenCalledWith("lia", "f1", "Compras");
    await waitFor(() => expect(form).not.toBeInTheDocument());
    await fireEvent.click(screen.getByRole("button", { name: "Remove politica.pdf" }));
    const ask = screen.getByRole("group", { name: "Remove politica.pdf?" });
    await fireEvent.click(within(ask).getByRole("button", { name: "Remove" }));
    expect(api().remove).toHaveBeenCalledWith("lia", "f1");
  });

  it("adds picked files, and gives each refusal's reason", async () => {
    show();
    await screen.findByText("Compras 2026");
    api().chooseFiles.mockResolvedValueOnce({
      added: [],
      refused: [
        { name: "a", reason: '"a" is 31 MB.' },
        { name: "b", reason: '"b" is a folder.' },
      ],
    });
    await fireEvent.click(screen.getByRole("button", { name: "Add file" }));
    expect(api().chooseFiles).toHaveBeenCalledWith("lia");
    expect((await screen.findAllByRole("alert")).map((alert) => alert.textContent)).toEqual([
      '"a" is 31 MB.',
      '"b" is a folder.',
    ]);
    await fireEvent.click(screen.getByRole("button", { name: "Add file" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("keeps a drop to itself, and swallows one while the agent is being created", async () => {
    const outside = vi.fn();
    for (const type of ["dragenter", "dragover", "drop"]) window.addEventListener(type, outside);
    try {
      const { onEnter, setSettingUp } = show();
      const target = await screen.findByText("Compras 2026");
      const dropped = new File(["x"], "novo.pdf");
      const dataTransfer = { types: ["Files"], files: [dropped] };
      await fireEvent.dragEnter(target, { dataTransfer });
      expect(onEnter).toHaveBeenCalled();
      expect(screen.getByTestId("context-drop-zone")).toHaveClass("context-drop-active");
      // Prevented: otherwise the browser would open the file.
      expect(fireEvent.dragOver(target, { dataTransfer })).toBe(false);
      expect(fireEvent.drop(target, { dataTransfer })).toBe(false);
      expect(api().addFiles).toHaveBeenCalledWith("lia", [dropped]);
      expect(screen.getByTestId("context-drop-zone")).not.toHaveClass("context-drop-active");

      setSettingUp(true);
      expect(fireEvent.drop(target, { dataTransfer })).toBe(false);
      expect(api().addFiles).toHaveBeenCalledTimes(1);
      expect(outside).not.toHaveBeenCalled();
      // Text dragged within a form is none of its business.
      fireEvent.drop(target, { dataTransfer: { types: ["text/plain"], files: [] } });
      expect(outside).toHaveBeenCalledTimes(1);
    } finally {
      for (const type of ["dragenter", "dragover", "drop"]) {
        window.removeEventListener(type, outside);
      }
    }
  });
});
