import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentContextBoard, ContextSuggestion } from "../../../shared/agent-context";
import { ContextSuggestions } from "./ContextSuggestionCard";

beforeEach(() => {
  Object.defineProperty(window, "openbot", {
    configurable: true,
    value: {
      agentContext: {
        acceptSuggestion: vi.fn(async () => undefined),
        dismissSuggestion: vi.fn(async () => undefined),
      },
    },
  });
});

const api = () => vi.mocked(window.openbot.agentContext);

function suggested(id: string, extra: Partial<ContextSuggestion> = {}): ContextSuggestion {
  return {
    id,
    conversationId: "lia",
    ownerId: "lia",
    ownerName: "Lia",
    title: "Resumos",
    text: "Em tópicos.",
    createdAt: "2026-12-27T10:00:00.000Z",
    ...extra,
  };
}

function show(suggestions: ContextSuggestion[], isThread = false) {
  const board = (items: ContextSuggestion[]): AgentContextBoard => ({
    conversationId: "lia",
    ownerId: "lia",
    notes: [],
    files: [],
    // The backend sends new objects each time.
    suggestions: structuredClone(items),
  });
  const [current, setCurrent] = createSignal<AgentContextBoard | null>(board(suggestions));
  render(() => <ContextSuggestions board={current()} isThread={isThread} />);
  return (items: ContextSuggestion[]) => setCurrent(board(items));
}

const card = (name = "Add this to Lia's context?") => screen.getByRole("region", { name });
const button = (name: string) => within(card()).getByRole("button", { name });

describe("ContextSuggestions", () => {
  it("shows the whole note and adds it as it is, once", async () => {
    show([suggested("s1")]);
    expect(card()).toHaveTextContent(/Resumos.*Em tópicos\./);
    expect(card()).not.toHaveTextContent("everywhere");
    const add = button("Add to context");
    await fireEvent.click(add);
    await fireEvent.click(add);
    expect(add).toBeDisabled();
    expect(api().acceptSuggestion).toHaveBeenCalledTimes(1);
    expect(api().acceptSuggestion).toHaveBeenCalledWith("s1", {
      title: "Resumos",
      text: "Em tópicos.",
    });
    expect(button("Dismiss")).toBeDisabled();
  });

  it("keeps an open edit through a refresh and through a refusal", async () => {
    const refresh = show([suggested("s1")]);
    await fireEvent.click(button("Edit"));
    const text = () => within(card()).getByLabelText("Note text");
    await fireEvent.input(text(), { target: { value: "Em cinco tópicos." } });
    refresh([suggested("s1"), suggested("s2", { ownerId: "rui", ownerName: "Rui" })]);
    expect(text()).toHaveValue("Em cinco tópicos.");
    expect(card()).toHaveTextContent("Title 7 / 80, text 17 / 2,000");
    expect(card("Add this to Rui's context?")).toHaveTextContent("Applies to Rui everywhere.");

    api().acceptSuggestion.mockRejectedValueOnce(new Error("There are already 20 notes."));
    await fireEvent.click(button("Add to context"));
    expect(await screen.findByRole("alert")).toHaveTextContent("There are already 20 notes.");
    expect(text()).toHaveValue("Em cinco tópicos.");
    await fireEvent.click(button("Add to context"));
    expect(api().acceptSuggestion).toHaveBeenLastCalledWith("s1", {
      title: "Resumos",
      text: "Em cinco tópicos.",
    });
    refresh([]);
    await waitFor(() => expect(screen.queryByRole("region")).not.toBeInTheDocument());
  });

  it("dismisses a thread's own suggestion, and names what a followed agent's applies to", async () => {
    const own = suggested("s1", { conversationId: "t1", ownerId: "t1", ownerName: "New thread" });
    show([own, suggested("s2", { conversationId: "t1" })], true);
    expect(card()).toHaveTextContent("Applies to Lia everywhere.");
    const mine = card("Add this to this thread's context?");
    expect(mine).not.toHaveTextContent("everywhere");
    await fireEvent.click(within(mine).getByRole("button", { name: "Dismiss" }));
    expect(api().dismissSuggestion).toHaveBeenCalledWith("s1");
    expect(api().acceptSuggestion).not.toHaveBeenCalled();
  });
});
