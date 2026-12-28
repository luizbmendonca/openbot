import type { AgentEvent, ConversationSnapshot } from "../../shared/ipc";
import type { AgentService } from "../agent-service";
import { waitFor } from "./agent-service-fakes";

/**
 * The person's screen is told of a conversation by events, and the queue says how a message ended
 * a moment before: its status changes in memory, then it is written to disk, then the screen is
 * told. A test that reads the screen waits here for what the screen has, and asserts afterwards: it
 * holds however long that moment is.
 */

/** A service and every event it told since it began. A `Bastion` of the memory bench is one. */
export interface Screen {
  readonly agents: Pick<AgentService, "listQueue">;
  readonly events: readonly AgentEvent[];
}

const ENDED = ["completed", "failed", "interrupted", "cancelled"];

function lastShown({ events }: Screen, botId: string): ConversationSnapshot | undefined {
  const last = events.findLast(
    (event) => event.type === "conversation" && event.snapshot.botId === botId,
  );
  return last?.type === "conversation" ? last.snapshot : undefined;
}

/**
 * Waits until the screen shows how the last message of an agent's queue ended, and no turn running.
 * The turn's answer and its memory line are on the screen by then. It is not the last event of a
 * turn: `turn-completed`, and before it `bots-changed` when there was an answer, come after it.
 */
export async function screenAtRest(screen: Screen, botId: string): Promise<void> {
  const now = () => {
    const last = screen.agents.listQueue(botId).deliveries.at(-1);
    const shown = lastShown(screen, botId);
    const message = shown?.messages.find(({ id }) => id === last?.id);
    return { queued: last?.status, shown: message?.delivery?.status, turn: shown?.activeTurnId };
  };
  await waitFor(
    () => {
      const { queued, shown, turn } = now();
      return queued !== undefined && ENDED.includes(queued) && shown === queued && turn === null;
    },
    () => {
      const { queued, shown, turn } = now();
      return (
        `the screen to show how the last message of "${botId}" ended, and no turn running ` +
        `(in the queue: ${queued ?? "no message"}; on the screen: ${shown ?? "not shown"}, ` +
        `${turn ? `turn ${turn} running` : "no turn running"})`
      );
    },
  );
}

/** Waits until the screen shows the turn that the queue says is running, and returns its id. */
export async function runningTurn(screen: Screen, botId: string): Promise<string> {
  let running: string | null | undefined;
  await waitFor(
    () => {
      running = screen.agents
        .listQueue(botId)
        .deliveries.find(({ status }) => status === "running")?.turnId;
      return Boolean(running) && lastShown(screen, botId)?.activeTurnId === running;
    },
    () =>
      `the screen to show the running turn of "${botId}" (in the queue: ${running ?? "none"}; ` +
      `on the screen: ${lastShown(screen, botId)?.activeTurnId ?? "none"})`,
  );
  return running as string;
}
