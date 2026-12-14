import { isAbsolute, relative, resolve } from "node:path";
import { normalizeResearchUrl, type ResearchService } from "../backend/research-service";
import { IPC_CHANNELS } from "../shared/ipc";

type Handler = (...arguments_: unknown[]) => unknown;

export interface ResearchIpcDependencies {
  /** Registers a renderer-trusted handler (handleTrusted in the app). */
  handle: (channel: string, handler: Handler) => void;
  service: Pick<
    ResearchService,
    "board" | "get" | "approve" | "deny" | "revoke" | "cancel" | "capturePage"
  >;
  /** userData/research: the only folder captures may be opened from. */
  researchRoot: string;
  /** shell.openPath: resolves to an error message, empty on success. */
  openPath: (path: string) => Promise<string>;
  /** shell.openExternal. */
  openExternal: (url: string) => Promise<void>;
}

const MAX_ID = 200;
const MAX_URL = 4_000;

export function registerResearchHandlers(deps: ResearchIpcDependencies): void {
  const { handle, service } = deps;
  handle(IPC_CHANNELS.researchBoard, (botId) =>
    service.board(botId === undefined || botId === null ? undefined : requireId(botId, "botId")),
  );
  handle(IPC_CHANNELS.researchApprove, (runId, url) =>
    service.approve(requireId(runId, "runId"), requireResearchUrl(url)),
  );
  handle(IPC_CHANNELS.researchDeny, (runId, url) =>
    service.deny(requireId(runId, "runId"), requireResearchUrl(url)),
  );
  handle(IPC_CHANNELS.researchRevoke, (botId, url) =>
    service.revoke(requireId(botId, "botId"), requireResearchUrl(url)),
  );
  handle(IPC_CHANNELS.researchCancel, (runId) => service.cancel(requireId(runId, "runId")));
  handle(IPC_CHANNELS.researchOpenCapture, async (runId, url) => {
    const id = requireId(runId, "runId");
    const target = requireResearchUrl(url);
    const run = service.get(id);
    if (!run) throw new Error("Research not found.");
    const capturePath = run.pages.find((page) => page.url === target)?.capturePath;
    if (!capturePath) throw new Error("This page has no capture.");
    if (!isInside(deps.researchRoot, capturePath) || !capturePath.endsWith(".png")) {
      throw new Error("Capture outside the research folder.");
    }
    const error = await deps.openPath(capturePath);
    if (error) throw new Error(error);
  });
  handle(IPC_CHANNELS.researchOpenPage, (url) => {
    const target = requireResearchUrl(url);
    // Only a page some research run holds: the renderer cannot open arbitrary URLs through this.
    const known = service.board().runs.some((run) => run.pages.some((page) => page.url === target));
    if (!known) throw new Error("This page is not part of any research.");
    return deps.openExternal(target);
  });
}

function requireId(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > MAX_ID) {
    throw new Error(`${field} is required.`);
  }
  return value;
}

/** An http(s) URL without credentials, normalized as the research service stores it. */
export function requireResearchUrl(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > MAX_URL) {
    throw new Error("URL is required.");
  }
  return normalizeResearchUrl(value);
}

/** True when `path` is strictly inside `root` once both are resolved. */
export function isInside(root: string, path: string): boolean {
  if (!isAbsolute(path)) return false;
  const child = relative(resolve(root), resolve(path));
  return child !== "" && !child.startsWith("..") && !isAbsolute(child);
}
