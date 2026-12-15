import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EmailBoard, EmailSend } from "../../../shared/email";
import type { BotMessage } from "../data";
import { canSendByEmail } from "./Conversation";
import { EmailConnectorPanel, sendSourceLabel } from "./EmailConnectorPanel";
import { EmailSendDialog } from "./EmailSendDialog";
import { EmailSendStatus } from "./EmailSendStatus";

const ACCOUNT = "owner@gmail.com";

function emailSend(patch: Partial<EmailSend> = {}): EmailSend {
  return {
    id: "send-1",
    key: "conversation.chief.msg-1",
    kind: "conversation",
    source: { kind: "conversation", botId: "chief", botName: "Chief" },
    botId: "chief",
    mailboxMessageId: null,
    replyMessageId: "msg-1",
    text: "Daily summary",
    textSha256: "digest-1",
    account: ACCOUNT,
    to: ACCOUNT,
    proposedTo: null,
    rfcMessageId: "<bastion.1@gmail.com>",
    state: "sent",
    waitingFor: null,
    detail: null,
    attempts: 1,
    lastAttemptAt: "2026-12-14T08:00:00.000Z",
    notFoundAt: null,
    receipt: {
      account: ACCOUNT,
      to: ACCOUNT,
      acceptedAt: "2026-12-14T08:00:00.000Z",
      gmailId: "1790000000000000001",
    },
    createdAt: "2026-12-14T08:00:00.000Z",
    updatedAt: "2026-12-14T08:00:00.000Z",
    ...patch,
  };
}

let board: EmailBoard;

beforeEach(() => {
  board = { connector: null, sends: [] };
  Object.defineProperty(window, "openbot", {
    configurable: true,
    value: {
      openUrl: vi.fn(async () => undefined),
      email: {
        board: vi.fn(async () => board),
        connect: vi.fn(async () => {
          board = {
            connector: {
              account: ACCOUNT,
              vaultKind: "os",
              verifiedAt: "2026-12-14T08:00:00.000Z",
            },
            sends: [],
          };
          return board;
        }),
        disconnect: vi.fn(async () => ({ ...board, connector: null })),
        previewConversationSend: vi.fn(async () => ({
          to: ACCOUNT,
          subject: "Bastion: reply from Chief",
          text: "Daily summary",
          sha256: "digest-1",
          existing: null,
        })),
        sendConversation: vi.fn(async () => emailSend()),
        confirm: vi.fn(async () => emailSend()),
        retry: vi.fn(async () => emailSend()),
        reconcile: vi.fn(async () => emailSend()),
        declareNotSent: vi.fn(async () => emailSend()),
      },
    },
  });
});

describe("EmailConnectorPanel", () => {
  it("connects once with the address and app password, then shows the account", async () => {
    render(() => {
      const [value, setValue] = createSignal<EmailBoard | null>(null);
      return <EmailConnectorPanel board={value()} onBoardChange={setValue} onClose={vi.fn()} />;
    });
    await fireEvent.input(await screen.findByLabelText("Gmail address"), {
      target: { value: ACCOUNT },
    });
    await fireEvent.input(screen.getByLabelText("App password"), {
      target: { value: "abcd efgh ijkl mnop" },
    });
    await fireEvent.click(screen.getByRole("button", { name: "Connect Gmail" }));
    expect(window.openbot.email.connect).toHaveBeenCalledWith({
      account: ACCOUNT,
      appPassword: "abcd efgh ijkl mnop",
    });
    expect(await screen.findByText(ACCOUNT)).toBeInTheDocument();
    expect(screen.getByText(/Pending sends stop/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
  });

  it("shows why Gmail refused the connection and forgets the typed password", async () => {
    vi.mocked(window.openbot.email.connect).mockRejectedValueOnce(
      new Error("Gmail refused the sign-in."),
    );
    render(() => <EmailConnectorPanel board={board} onBoardChange={vi.fn()} onClose={vi.fn()} />);
    await fireEvent.input(screen.getByLabelText("Gmail address"), { target: { value: ACCOUNT } });
    const password = screen.getByLabelText("App password") as HTMLInputElement;
    await fireEvent.input(password, { target: { value: "wrong" } });
    await fireEvent.click(screen.getByRole("button", { name: "Connect Gmail" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Gmail refused the sign-in.");
    expect(password.value).toBe("");
  });
});

describe("EmailConnectorPanel sends", () => {
  it("names where each send came from: a conversation, a routine or a workflow", async () => {
    const workflowSend = emailSend({
      id: "send-3",
      key: "workflow.w1.run-1",
      kind: "workflow",
      source: {
        kind: "workflow",
        workflowId: "w1",
        workflowName: "After the survey",
        runId: "run-1",
      },
      replyMessageId: null,
    });
    const routineSend = emailSend({
      id: "send-2",
      key: "routine.r1.o1",
      kind: "routine",
      source: {
        kind: "routine",
        routineId: "r1",
        routineName: "Daily survey",
        occurrenceId: "o1",
        trigger: "manual",
        identity: "by hand",
      },
    });
    expect(sendSourceLabel(workflowSend)).toBe("Workflow After the survey");
    expect(sendSourceLabel(routineSend)).toBe("Routine Daily survey");
    expect(sendSourceLabel(emailSend())).toBe("Conversation with Chief");

    board = {
      connector: { account: ACCOUNT, vaultKind: "os", verifiedAt: "2026-12-14T08:00:00.000Z" },
      sends: [workflowSend, routineSend, emailSend()],
    };
    render(() => {
      const [value, setValue] = createSignal<EmailBoard | null>(null);
      return <EmailConnectorPanel board={value()} onBoardChange={setValue} onClose={vi.fn()} />;
    });
    const list = await screen.findByRole("region", { name: "Email sends" });
    expect(list).toHaveTextContent("Workflow After the survey");
    expect(list).toHaveTextContent("Routine Daily survey");
    expect(list).toHaveTextContent("Conversation with Chief");
  });
});

describe("EmailSendDialog", () => {
  it("shows the destination and exact text, and sends with the reviewed digest", async () => {
    render(() => (
      <EmailSendDialog
        botId="chief"
        messageId="msg-1"
        board={board}
        onOpenConnector={vi.fn()}
        onClose={vi.fn()}
      />
    ));
    expect(await screen.findByText(ACCOUNT)).toBeInTheDocument();
    expect(screen.getByText("Daily summary")).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Send email" }));
    expect(window.openbot.email.sendConversation).toHaveBeenCalledWith({
      botId: "chief",
      messageId: "msg-1",
      sha256: "digest-1",
      to: ACCOUNT,
    });
    await waitFor(() => expect(screen.getByText("Sent")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Send email" })).not.toBeInTheDocument();
  });

  it("asks to connect Gmail first when no account is connected", async () => {
    vi.mocked(window.openbot.email.previewConversationSend).mockResolvedValueOnce({
      to: null,
      subject: "Bastion: reply from Chief",
      text: "Daily summary",
      sha256: "digest-1",
      existing: null,
    });
    const onOpenConnector = vi.fn();
    render(() => (
      <EmailSendDialog
        botId="chief"
        messageId="msg-1"
        board={board}
        onOpenConnector={onOpenConnector}
        onClose={vi.fn()}
      />
    ));
    await fireEvent.click(await screen.findByRole("button", { name: "Connect Gmail" }));
    expect(onOpenConnector).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Send email" })).toBeDisabled();
  });
});

describe("EmailSendStatus", () => {
  it("shows the receipt of a sent email", () => {
    render(() => <EmailSendStatus send={emailSend()} />);
    expect(screen.getByText(/Gmail id 1790000000000000001/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("offers sending again only after Gmail had no trace of an uncertain send", async () => {
    const { unmount } = render(() => (
      <EmailSendStatus send={emailSend({ state: "uncertain", receipt: null })} />
    ));
    expect(screen.getByRole("button", { name: "Check in Gmail" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /send again/ })).not.toBeInTheDocument();
    unmount();
    render(() => (
      <EmailSendStatus
        send={emailSend({ state: "uncertain", receipt: null, notFoundAt: "2026-12-14T08:01:00Z" })}
      />
    ));
    await fireEvent.click(screen.getByRole("button", { name: "It didn't arrive, send again" }));
    expect(window.openbot.email.declareNotSent).toHaveBeenCalledWith("send-1");
  });

  it("retries a failed send and confirms an account change with the frozen digest", async () => {
    render(() => (
      <>
        <EmailSendStatus send={emailSend({ id: "failed", state: "failed", receipt: null })} />
        <EmailSendStatus
          send={emailSend({
            id: "confirm",
            state: "waiting",
            waitingFor: "confirmation",
            receipt: null,
            proposedTo: "new@gmail.com",
          })}
        />
      </>
    ));
    await fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(window.openbot.email.retry).toHaveBeenCalledWith("failed");
    await fireEvent.click(screen.getByRole("button", { name: "Send from the connected account" }));
    expect(window.openbot.email.confirm).toHaveBeenCalledWith(
      "confirm",
      "digest-1",
      "new@gmail.com",
    );
  });

  it("confirms the proposed destination it displays, not the old account", async () => {
    render(() => (
      <EmailSendStatus
        send={emailSend({
          id: "stale",
          state: "waiting",
          waitingFor: "confirmation",
          receipt: null,
          proposedTo: "b@gmail.com",
        })}
      />
    ));
    expect(screen.getByText(`To: b@gmail.com (was ${ACCOUNT})`)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Send from the connected account" }));
    expect(window.openbot.email.confirm).toHaveBeenCalledWith("stale", "digest-1", "b@gmail.com");
    expect(window.openbot.email.confirm).not.toHaveBeenCalledWith("stale", "digest-1", ACCOUNT);
  });

  it("shows the connected account, not the old one, as the destination awaiting confirmation", () => {
    render(() => (
      <EmailSendStatus
        send={emailSend({
          state: "waiting",
          waitingFor: "confirmation",
          receipt: null,
          proposedTo: "new@gmail.com",
        })}
      />
    ));
    expect(screen.getByText(`To: new@gmail.com (was ${ACCOUNT})`)).toBeInTheDocument();
    expect(screen.queryByText(`To: ${ACCOUNT}`)).not.toBeInTheDocument();
  });
});

describe("canSendByEmail", () => {
  const reply: BotMessage = { id: "m", author: "bot", body: "Result", time: "", kind: "text" };

  it("accepts only a finished reply of the agent", () => {
    expect(canSendByEmail(reply)).toBe(true);
    expect(canSendByEmail({ ...reply, author: "you" })).toBe(false);
    expect(canSendByEmail({ ...reply, streaming: true })).toBe(false);
    expect(canSendByEmail({ ...reply, status: "Failed" })).toBe(false);
    expect(canSendByEmail({ ...reply, kind: "thinking" })).toBe(false);
    expect(canSendByEmail({ ...reply, body: " " })).toBe(false);
  });
});
