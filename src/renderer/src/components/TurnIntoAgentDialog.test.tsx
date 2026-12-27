import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import type { ConvertThreadInput } from "../../../shared/ipc";
import { AGENT_INSTRUCTIONS_MAX_LENGTH } from "../../../shared/ipc";
import type { BotProfile } from "../data";
import { TurnIntoAgentDialog } from "./TurnIntoAgentDialog";

const THREAD = {
  id: "thread-1",
  name: "Trip plan",
  role: "",
  description: "Answer in bullets.",
  avatarShape: "galet",
  avatarColor: "auto",
  kind: "thread",
} as BotProfile;
const LIA = {
  ...THREAD,
  id: "lia",
  name: "Lia",
  role: "Analyst",
  description: "Cite sources.",
  kind: undefined,
};

function open(thread: Partial<BotProfile> = {}, agent?: BotProfile) {
  const onConfirm = vi
    .fn<(input: ConvertThreadInput) => Promise<void>>()
    .mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(() => (
    <TurnIntoAgentDialog
      thread={{ ...THREAD, ...thread }}
      agent={agent}
      onConfirm={onConfirm}
      onClose={onClose}
    />
  ));
  return { onConfirm, onClose };
}
const submit = () => screen.getByRole("button", { name: "Turn into agent" });

describe("TurnIntoAgentDialog", () => {
  it("starts from the thread, and sends what the person chose", async () => {
    const { onConfirm } = open();
    expect(screen.getByLabelText("Agent name")).toHaveValue("Trip plan");
    expect(screen.getByLabelText("Agent prompt")).toHaveValue("Answer in bullets.");
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(
      /leaves Threads and appears in Agents/,
    );
    await fireEvent.click(screen.getByRole("button", { name: "Edit agent avatar" }));
    await fireEvent.click(screen.getByRole("button", { name: "Blue character color" }));
    await fireEvent.input(screen.getByLabelText("Agent title"), { target: { value: "Planner" } });
    await fireEvent.click(submit());
    expect(onConfirm).toHaveBeenCalledWith({
      botId: "thread-1",
      name: "Trip plan",
      role: "Planner",
      description: "Answer in bullets.",
      avatarShape: "galet",
      avatarColor: "blue",
    });
  });

  it("asks for a name when the thread has no title yet", async () => {
    open({ name: "New thread", titlePending: true });
    expect(screen.getByLabelText("Agent name")).toHaveValue("");
    expect(submit()).toBeDisabled();
    await fireEvent.input(screen.getByLabelText("Agent name"), { target: { value: "Nina" } });
    expect(submit()).toBeEnabled();
  });

  it("starts from the followed agent and never drops the thread's own prompt silently", async () => {
    const { onConfirm } = open({}, LIA);
    expect(
      screen.getByText(/Lia itself does not change\. Its notes and files are not copied/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Agent title")).toHaveValue("Analyst");
    expect(screen.getByLabelText("Agent prompt")).toHaveValue("Cite sources.");
    expect(screen.getByText(/gets it only if you add it/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Add to the prompt" }));
    expect(screen.queryByText(/gets it only if/)).not.toBeInTheDocument();
    await fireEvent.click(submit());
    expect(onConfirm.mock.calls[0]?.[0].description).toBe("Cite sources.\n\nAnswer in bullets.");
  });

  it("says when the prompt still mentions the followed agent, and never changes it", async () => {
    open({}, { ...LIA, description: "You are Lia." });
    const prompt = screen.getByLabelText("Agent prompt");
    expect(screen.getByText("The prompt still mentions Lia.")).toBeInTheDocument();
    expect(prompt).toHaveAccessibleDescription("The prompt still mentions Lia.");
    expect(prompt).toHaveValue("You are Lia.");
    await fireEvent.input(prompt, { target: { value: "You are Liana, not Júlia or aLia." } });
    expect(screen.queryByText(/still mentions/)).not.toBeInTheDocument();
    await fireEvent.input(prompt, { target: { value: "Follow Lia's rules." } });
    expect(screen.getByText(/still mentions Lia/)).toBeInTheDocument();
    // Called the same, the mention is right.
    await fireEvent.input(screen.getByLabelText("Agent name"), { target: { value: "Lia" } });
    expect(screen.queryByText(/still mentions/)).not.toBeInTheDocument();
  });

  it("refuses a prompt over the limit", async () => {
    open({ description: "x".repeat(AGENT_INSTRUCTIONS_MAX_LENGTH - 5) }, LIA);
    expect(submit()).toBeEnabled();
    await fireEvent.click(screen.getByRole("button", { name: "Add to the prompt" }));
    expect(screen.getByRole("alert")).toHaveTextContent("The prompt is too long");
    expect(submit()).toBeDisabled();
  });

  it("sends once, cannot close while busy, and keeps the fields after an error", async () => {
    const { onConfirm, onClose } = open();
    let refuse: (error: Error) => void = () => undefined;
    onConfirm.mockImplementation(() => new Promise((_, reject) => (refuse = reject)));
    await fireEvent.input(screen.getByLabelText("Agent name"), { target: { value: "Nina" } });
    const button = submit();
    await fireEvent.click(button);
    await fireEvent.submit(screen.getByRole("dialog"));
    await fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    refuse(new Error("Error invoking remote method 'x': Error: Stop the current reply."));
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Stop the current reply\.$/);
    expect(screen.getByLabelText("Agent name")).toHaveValue("Nina");
    await waitFor(() => expect(button).toBeEnabled());
    await fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
