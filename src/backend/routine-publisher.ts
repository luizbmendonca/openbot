import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export interface RoutinePublication {
  id: string;
  routineId: string;
  destination: string;
  content: string;
  sha256: string;
}
export class PublicationFailure extends Error {
  constructor(
    readonly outcome: "not-sent" | "rejected",
    message: string,
  ) {
    super(message);
  }
}

export interface RoutinePublisher {
  publish(input: RoutinePublication): Promise<{ receipt: string }>;
  reconcile(input: RoutinePublication): Promise<{ receipt: string } | null>;
}

// A durable inbox for the controlled pilot destination, with its own transaction/receipt.
export class PilotInbox implements RoutinePublisher {
  constructor(private readonly db: DatabaseSync) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS pilot_inbox(id TEXT PRIMARY KEY, sha TEXT NOT NULL, content TEXT NOT NULL, receipt TEXT NOT NULL)",
    );
  }
  async publish(input: RoutinePublication) {
    if (input.destination !== "local:inbox") throw new Error("Unknown inbox.");
    const receipt = createHash("sha256")
      .update(input.id + input.sha256)
      .digest("hex");
    this.db
      .prepare("INSERT INTO pilot_inbox VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING")
      .run(input.id, input.sha256, input.content, receipt);
    const found = await this.reconcile(input);
    if (!found) throw new Error("Destination receipt mismatch.");
    return found;
  }
  async reconcile(input: RoutinePublication) {
    const item = this.db
      .prepare("SELECT receipt FROM pilot_inbox WHERE id=? AND sha=?")
      .get(input.id, input.sha256);
    return item ? { receipt: String(item.receipt) } : null;
  }
}
