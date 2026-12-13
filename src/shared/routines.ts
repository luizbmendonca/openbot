export type WorkflowStep =
  | { kind: "append-text"; text: string }
  | { kind: "append-file"; fileId: string; name: string }
  | { kind: "browser-click"; url: string; button: string };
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
  | "browser"
  | "browser-action-pending"
  | "awaiting-approval"
  | "approved"
  | "sending"
  | "rejected"
  | "uncertain"
  | "delivered"
  | "blocked";
export interface ApprovalOptions {
  expiresAt?: number;
  alternativeRunId?: string;
}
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
  browserEvents?: {
    step: number;
    tabId: string;
    at: number;
    kind: "opened" | "paused" | "reread" | "clicked";
    pageHash?: string;
    revision?: number;
  }[];
  approval?: {
    grantId?: string;
    expiresAt?: number;
    actor: "operator";
    at: number;
    version: number;
    destination: string;
    sha256: string;
  };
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
  advanceBrowser(owner: string, run: string): Promise<RoutineRun>;
  webhook(owner: string, routine: string, publicKey: string | null): Promise<void>;
  revokeApproval(owner: string, run: string): Promise<RoutineRun>;
  approve(
    owner: string,
    run: string,
    sha256: string,
    options?: ApprovalOptions,
  ): Promise<RoutineRun>;
  publish(owner: string, run: string): Promise<RoutineRun>;
  recordReceipt(owner: string, run: string, receipt: string): Promise<RoutineRun>;
  reconcile(owner: string, run: string): Promise<RoutineRun>;
  revise(owner: string, run: string): Promise<RoutineRun>;
}
