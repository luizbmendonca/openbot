import { fireEvent, render, screen } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import type { PendingAction } from "../../../shared/groups";
import { GroupActionCard } from "./GroupActionCard";

function action(patch: Partial<PendingAction> = {}): PendingAction {
  return {
    id: "a1",
    roundId: "r1",
    callId: "c1",
    participationId: "p1",
    proposedBy: "Bia",
    request: {
      kind: "send_email",
      to: ["team@example.com", "ops@example.com"],
      subject: "Pilot plan",
      body: "4 weeks, 40 customers.",
    },
    target: null,
    state: "proposed",
    detail: null,
    resultRef: null,
    createdAt: "2026-12-19T12:00:00.000Z",
    expiresAt: "2026-12-20T12:00:00.000Z",
    decidedAt: null,
    resolvedAt: null,
    ...patch,
  };
}

describe("GroupActionCard", () => {
  it("shows who proposed it and exactly what will happen, then the person's decision", async () => {
    const onDecide = vi.fn(async () => undefined);
    render(() => <GroupActionCard action={action()} blockedReason={null} onDecide={onDecide} />);
    expect(screen.getByText("Proposed by Bia")).toBeTruthy();
    expect(screen.getByText("team@example.com, ops@example.com")).toBeTruthy();
    expect(screen.getByText("Pilot plan")).toBeTruthy();
    expect(screen.getByText("4 weeks, 40 customers.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Refuse" }));
    expect(onDecide).toHaveBeenCalledWith("refuse");
  });

  it("keeps Confirm disabled with the reason while a prerequisite is missing", () => {
    const onDecide = vi.fn(async () => undefined);
    render(() => (
      <GroupActionCard
        action={action()}
        blockedReason="Connect Gmail in Settings to send email."
        onDecide={onDecide}
      />
    ));
    const confirm = screen.getByRole("button", { name: "Confirm" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(screen.getByText("Connect Gmail in Settings to send email.")).toBeTruthy();
    fireEvent.click(confirm);
    expect(onDecide).not.toHaveBeenCalled();
  });

  it("offers no decision once it is settled", () => {
    render(() => (
      <GroupActionCard
        action={action({ state: "refused", detail: "Refused: nothing was done." })}
        blockedReason={null}
        onDecide={async () => undefined}
      />
    ));
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(screen.getByText("Refused: nothing was done.")).toBeTruthy();
  });
});
