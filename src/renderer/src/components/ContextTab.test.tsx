import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { ContextTab } from "./ContextTab";

describe("ContextTab", () => {
  it("drops an open draft when its thread becomes an agent, and not on other changes", async () => {
    const [bot, setBot] = createSignal({ thread: true, prompt: "Thread prompt." });
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(() => (
      <ContextTab
        botId="thread-1"
        upkeepBotId="thread-1"
        prompt={bot().prompt}
        updatedAt={null}
        thread={bot().thread}
        onSave={onSave}
      />
    ));
    await fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await fireEvent.input(screen.getByRole("textbox"), { target: { value: "Old draft." } });
    setBot({ thread: true, prompt: "Changed elsewhere." });
    expect(screen.getByRole("textbox")).toHaveValue("Old draft.");

    setBot({ thread: false, prompt: "Agent prompt." });
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByText("Agent prompt.")).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("textbox")).toHaveValue("Agent prompt.");
    expect(onSave).not.toHaveBeenCalled();
  });
});
