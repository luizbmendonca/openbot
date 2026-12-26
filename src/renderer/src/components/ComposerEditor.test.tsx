import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { BotProfile } from "../data";
import { ComposerEditor, tightenMentions } from "./ComposerEditor";

function renderComposer(bots: BotProfile[] = [], mentionTag?: (bot: BotProfile) => string) {
  const onSubmit = vi.fn();
  const onValueChange = vi.fn();

  render(() => {
    const [value, setValue] = createSignal("");
    return (
      <ComposerEditor
        botId="chief"
        bots={bots}
        value={value()}
        placeholder="Message Chief"
        ariaLabel="Message Chief"
        disabled={false}
        onValueChange={(nextValue) => {
          onValueChange(nextValue);
          setValue(nextValue);
        }}
        onSubmit={onSubmit}
        mentionTag={mentionTag}
      />
    );
  });

  return {
    editor: screen.getByRole("textbox", { name: "Message Chief" }),
    onSubmit,
    onValueChange,
  };
}

function placeCaretAtEnd(editor: HTMLElement): void {
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

describe("ComposerEditor", () => {
  it("keeps repeated Shift+Enter line breaks in the draft", async () => {
    const { editor, onSubmit, onValueChange } = renderComposer();
    editor.textContent = "First line";
    placeCaretAtEnd(editor);
    await fireEvent.input(editor);

    await fireEvent.keyDown(editor, { key: "Enter", shiftKey: true });
    placeCaretAtEnd(editor);
    await fireEvent.keyDown(editor, { key: "Enter", shiftKey: true });

    expect(onSubmit).not.toHaveBeenCalled();
    expect(onValueChange).toHaveBeenLastCalledWith("First line\n\n");
    expect(editor.textContent).toBe("First line\n\n");
  });

  it("submits with Enter without changing the multiline draft", async () => {
    const { editor, onSubmit, onValueChange } = renderComposer();
    editor.textContent = "First line\nSecond line";
    placeCaretAtEnd(editor);
    await fireEvent.input(editor);

    await fireEvent.keyDown(editor, { key: "Enter" });

    expect(onValueChange).toHaveBeenLastCalledWith("First line\nSecond line");
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(editor.textContent).toBe("First line\nSecond line");
  });

  it("does not submit when Enter confirms IME composition", async () => {
    const { editor, onSubmit } = renderComposer();

    await fireEvent.compositionStart(editor);
    await fireEvent.keyDown(editor, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();

    await fireEvent.compositionEnd(editor);
    await fireEvent.keyDown(editor, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("preserves multiline plain text when pasted", async () => {
    const { editor, onValueChange } = renderComposer();
    placeCaretAtEnd(editor);

    await fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        getData: () => "First line\r\nSecond line\rThird line",
      },
    });

    expect(onValueChange).toHaveBeenLastCalledWith("First line\nSecond line\nThird line");
    expect(editor.textContent).toBe("First line\nSecond line\nThird line");
  });

  it("does not offer an agent still being created in the mention picker", async () => {
    const profile = (id: string, name: string, setup: BotProfile["setup"]): BotProfile =>
      ({ id, name, role: "", setup }) as BotProfile;
    const { editor } = renderComposer([
      profile("chief", "Chief", null),
      profile("sales", "Sales", null),
      profile("draft", "Draft agent", { stage: "identity", updatedAt: "2026-12-14" }),
    ]);
    editor.textContent = "@";
    placeCaretAtEnd(editor);
    await fireEvent.input(editor);
    const picker = await screen.findByRole("listbox", { name: "Tag an agent" });
    expect(
      Array.from(picker.querySelectorAll('[role="option"]')).map((o) => o.textContent),
    ).toEqual([expect.stringContaining("Sales")]);
  });

  it("never offers a standalone thread in the mention picker", async () => {
    const profile = (id: string, name: string, kind?: "thread"): BotProfile =>
      ({ id, name, role: "", setup: null, ...(kind ? { kind } : {}) }) as BotProfile;
    const { editor } = renderComposer([
      profile("chief", "Chief"),
      profile("lia", "Lia"),
      profile("thread-1", "Trip plan", "thread"),
    ]);
    editor.textContent = "@";
    placeCaretAtEnd(editor);
    await fireEvent.input(editor);
    const picker = await screen.findByRole("listbox", { name: "Tag an agent" });
    expect(
      Array.from(picker.querySelectorAll('[role="option"]')).map((o) => o.textContent),
    ).toEqual([expect.stringContaining("Lia")]);
  });

  it("tags each name in the @ list as the caller says, Agent by default", async () => {
    const profile = (id: string, name: string): BotProfile =>
      ({ id, name, role: "", setup: null }) as BotProfile;
    const { editor } = renderComposer(
      [profile("p-1", "Caio"), profile("p-2", "Caio · conversation")],
      (bot) => (bot.id === "p-2" ? "Conversation" : "Agent"),
    );
    editor.textContent = "@";
    placeCaretAtEnd(editor);
    await fireEvent.input(editor);
    const picker = await screen.findByRole("listbox", { name: "Tag an agent" });
    expect(
      Array.from(picker.querySelectorAll('[role="option"]')).map((o) => o.textContent),
    ).toEqual(["CaioAgent", "Caio · conversationConversation"]);
  });

  it("keeps punctuation right after a mention, without the space the picker added", async () => {
    const { editor, onValueChange } = renderComposer([
      { id: "caio", name: "Caio", role: "", setup: null } as BotProfile,
    ]);
    editor.textContent = "@Ca";
    placeCaretAtEnd(editor);
    await fireEvent.input(editor);
    await fireEvent.click(await screen.findByRole("option", { name: /Caio/ }));
    expect(onValueChange).toHaveBeenLastCalledWith("@[Caio](caio) ");
    // Right after picking, the caret is just past the mention's trailing space.
    placeCaretAtEnd(editor);
    // Typing a comma: the beforeinput takes the space back, then the browser inserts the comma.
    await fireEvent(
      editor,
      new InputEvent("beforeinput", { inputType: "insertText", data: ",", bubbles: true }),
    );
    const selection = window.getSelection();
    const node = selection?.anchorNode as Text;
    expect(node.nodeType).toBe(Node.TEXT_NODE);
    node.insertData(selection?.anchorOffset ?? 0, ", dá");
    await fireEvent.input(editor);
    expect(onValueChange).toHaveBeenLastCalledWith("@[Caio](caio), dá");
    expect(editor.textContent).toBe("Caio, dá");
    expect(tightenMentions("@[Caio](caio) , dá @[Bia](b) ok")).toBe(
      "@[Caio](caio), dá @[Bia](b) ok",
    );
  });
});
