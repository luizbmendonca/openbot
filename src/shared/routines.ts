export type WorkflowStep =
  | { kind: "append-text"; text: string }
  | { kind: "append-file"; fileId: string; name: string };
export interface RoutineDraft {
  steps?: WorkflowStep[];
  name: string;
  content: string;
  destination: string;
  schedule: { time: string; zone: string; missed: "skip" | "latest" } | null;
  // The desktop grants file access through its native picker.
  fileId: string | null;
}
export interface Routine extends RoutineDraft {
  id: string;
  owner: string;
  version: number;
  webhookEnabled: boolean;
}
export type RunState =
  | "awaiting-approval"
  | "approved"
  | "sending"
  | "uncertain"
  | "delivered"
  | "blocked";
export interface RoutineRun {
  id: string;
  routineId: string;
  owner: string;
  version: number;
  name: string;
  trigger: "manual" | "schedule" | "webhook";
  occurrence: string;
  createdAt: number;
  destination: string;
  content: string;
  sha256: string;
  state: RunState;
  receipt: string | null;
  detail: string | null;
}
export interface RoutineBoard {
  routines: Routine[];
  runs: RoutineRun[];
  webhookOrigin: string | null;
  webhookError: string | null;
}
export interface RoutinesApi {
  list(owner: string): Promise<RoutineBoard>;
  save(owner: string, id: string | null, version: number, draft: RoutineDraft): Promise<Routine>;
  revokeFile(owner: string, id: string): Promise<void>;
  chooseFile(owner: string): Promise<{ id: string; name: string } | null>;
  trigger(owner: string, routine: string, requestId: string): Promise<RoutineRun>;
  webhook(owner: string, routine: string, publicKey: string | null): Promise<void>;
  approve(owner: string, run: string, sha256: string): Promise<RoutineRun>;
  publish(owner: string, run: string): Promise<RoutineRun>;
  recordReceipt(owner: string, run: string, receipt: string): Promise<RoutineRun>;
  reconcile(owner: string, run: string): Promise<RoutineRun>;
  revise(owner: string, run: string): Promise<RoutineRun>;
}
