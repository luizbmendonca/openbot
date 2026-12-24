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
 * That is the last thing told of a turn: its answer and its memory line were told before it.
 */
export async function screenAtRest(screen: Screen, botId: string): Promise<void> {
  await waitFor(() => {
    const last = screen.agents.listQueue(botId).deliveries.at(-1);
    const shown = lastShown(screen, botId);
    const message = shown?.messages.find(({ id }) => id === last?.id);
    return (
      last !== undefined &&
      ENDED.includes(last.status) &&
      message?.delivery?.status === last.status &&
      shown?.activeTurnId === null
    );
  });
}

/** Waits until the screen shows the turn that the queue says is running, and returns its id. */
export async function runningTurn(screen: Screen, botId: string): Promise<string> {
  let running: string | null | undefined;
  await waitFor(() => {
    running = screen.agents
      .listQueue(botId)
      .deliveries.find(({ status }) => status === "running")?.turnId;
    return Boolean(running) && lastShown(screen, botId)?.activeTurnId === running;
  });
  return running as string;
}
