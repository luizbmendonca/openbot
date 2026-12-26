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
    render(() => (
      <GroupActionCard
        action={action()}
        groupTitle="Pilot"
        blockedReason={null}
        onDecide={onDecide}
      />
    ));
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
        groupTitle="Pilot"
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
        groupTitle="Pilot"
        blockedReason={null}
        onDecide={async () => undefined}
      />
    ));
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(screen.getByText("Refused: nothing was done.")).toBeTruthy();
  });

  it("shows the whole email body, scrollable, and the signature Bastion adds under it", () => {
    const body = `${"Line of the plan.\n".repeat(120)}Last line: 40 customers.`;
    render(() => (
      <GroupActionCard
        action={action({
          request: {
            kind: "send_email",
            to: ["team@example.com"],
            subject: "Pilot plan",
            body,
          },
        })}
        groupTitle="Pilot"
        blockedReason={null}
        onDecide={async () => undefined}
      />
    ));
    const shownBody = screen.getByTitle("Email body");
    expect(shownBody.textContent).toBe(body);
    expect(shownBody.classList.contains("group-action-body")).toBe(true);
    expect(
      screen.getByText(/Sent by Bastion from the group "Pilot": proposed by Bia, confirmed by you/),
    ).toBeTruthy();
  });

  it("shows a connection write's whole arguments", () => {
    const args = { name: "Pilot", notes: "x".repeat(2_000), lines: [1, 2, 3] };
    render(() => (
      <GroupActionCard
        action={action({
          request: { kind: "connection_write", connectionId: "crm", tool: "create_deal", args },
          target: "CRM",
        })}
        groupTitle="Pilot"
        blockedReason={null}
        onDecide={async () => undefined}
      />
    ));
    expect(screen.getByTitle("Arguments").textContent).toBe(JSON.stringify(args, null, 2));
  });

  it("shows a card of an unknown kind without crashing, and never lets it be confirmed", () => {
    const onDecide = vi.fn(async () => undefined);
    render(() => (
      <GroupActionCard
        action={action({ request: { kind: "wire_money", amount: 10 } as never })}
        groupTitle="Pilot"
        blockedReason={null}
        onDecide={onDecide}
      />
    ));
    expect(screen.getByText("Unknown action")).toBeTruthy();
    const confirm = screen.getByRole("button", { name: "Confirm" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(confirm);
    expect(onDecide).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Refuse" }));
    expect(onDecide).toHaveBeenCalledWith("refuse");
  });
});
