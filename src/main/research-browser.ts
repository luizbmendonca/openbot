import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BrowserWindow, session } from "electron";
import { APP_NAME } from "../shared/branding";
import { createResearchLoadQueue, LOAD_CANCELLED } from "./research-load-queue";

/** Page text kept per read; the research service keeps the same bound. */
export const RESEARCH_READER_MAX_TEXT = 24_000;
export const RESEARCH_READER_TIMEOUT_MS = 30_000;
/** Server redirects the reader follows (http/https only) before it gives up. */
export const RESEARCH_READER_MAX_REDIRECTS = 3;

const PAGE_POLICY = "default-src 'none'; img-src 'none'; style-src 'unsafe-inline'; sandbox";
const SAFE_RUN_ID = /^[A-Za-z0-9_-]{1,128}$/;

export interface ResearchReaderOptions {
  /** userData/research: captures are written to `<root>/<runId>/`. */
  researchRoot: string;
  timeoutMs?: number;
}

export interface ResearchReadInput {
  runId: string;
  url: string;
  /** Aborts a queued or in-flight load (the run was cancelled or ended). */
  signal?: AbortSignal;
  /** True for an address the reader must not load (revoked): a redirect to it is refused. */
  refuses?: (url: string) => boolean;
}

export interface ResearchReader {
  /**
   * `redirects` lists every address the page redirected to, in order; `finalUrl` is the address
   * the text came from. The caller checks each of them against the person's revocations.
   */
  readPage: (
    input: ResearchReadInput,
  ) => Promise<{ text: string; title?: string; finalUrl: string; redirects: string[] }>;
  capturePage: (
    input: ResearchReadInput,
  ) => Promise<{ path: string; finalUrl: string; redirects: string[] }>;
}

/**
 * The app's reader: an isolated, non-persistent session per run that only lets GET main-frame
 * requests to the asked URL through, plus at most RESEARCH_READER_MAX_REDIRECTS http(s) server
 * redirects. Subresources, page navigations, popups, downloads, permissions, cookies and page
 * scripts are blocked.
 */
export function createResearchReader(options: ResearchReaderOptions): ResearchReader {
  // One load per run at a time (the session's request filter allows exactly one URL); each
  // load's timeout runs from the moment it starts, not while it waits its turn.
  const queue = createResearchLoadQueue(options.timeoutMs ?? RESEARCH_READER_TIMEOUT_MS);

  return {
    readPage: ({ runId, url, signal, refuses }) =>
      queue.run(runId, signal, (loadSignal) =>
        withIsolatedPage(runId, url, loadSignal, refuses, async (window, finalUrl, redirects) => {
          const text: unknown = await window.webContents.executeJavaScriptInIsolatedWorld(1001, [
            {
              code: `(document.body ? document.body.innerText : "").slice(0, ${RESEARCH_READER_MAX_TEXT})`,
            },
          ]);
          if (typeof text !== "string") throw new Error("The page text is not available.");
          const title = window.webContents.getTitle().trim();
          return title && title !== url && title !== finalUrl
            ? { text, title, finalUrl, redirects }
            : { text, finalUrl, redirects };
        }),
      ),
    capturePage: ({ runId, url, signal, refuses }) =>
      queue.run(runId, signal, (loadSignal) =>
        withIsolatedPage(runId, url, loadSignal, refuses, async (window, finalUrl, redirects) => {
          const image = await captureHidden(window);
          const folder = join(options.researchRoot, runId);
          await mkdir(folder, { recursive: true });
          const name = `${createHash("sha256").update(url).digest("hex").slice(0, 24)}.png`;
          const path = join(folder, name);
          await writeFile(path, image.toPNG());
          return { path, finalUrl, redirects };
        }),
      ),
  };
}

async function withIsolatedPage<T>(
  runId: string,
  url: string,
  signal: AbortSignal,
  refuses: ((url: string) => boolean) | undefined,
  task: (window: BrowserWindow, finalUrl: string, redirects: string[]) => Promise<T>,
): Promise<T> {
  if (!SAFE_RUN_ID.test(runId)) throw new Error("Invalid research.");
  if (signal.aborted) throw new Error(LOAD_CANCELLED);
  const target = exactHttpUrl(url);
  // No "persist:" prefix: the partition lives in memory only.
  const isolated = session.fromPartition(`research-${runId}`, { cache: false });
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.setPermissionCheckHandler(() => false);
  // The asked URL and the redirect targets accepted so far, in order.
  const allowed = [target];
  let redirectError: string | null = null;
  const acceptRedirect = (raw: string): boolean => {
    let next: string;
    try {
      next = exactHttpUrl(raw);
    } catch {
      redirectError = "The page redirected to an address that is not HTTP(S).";
      return false;
    }
    if (allowed.includes(next)) return true;
    if (refuses?.(next)) {
      redirectError = "The page redirected to an address the person revoked.";
      return false;
    }
    if (allowed.length > RESEARCH_READER_MAX_REDIRECTS) {
      redirectError = "The page redirected too many times.";
      return false;
    }
    allowed.push(next);
    return true;
  };
  isolated.webRequest.onBeforeRequest((details, callback) => {
    callback({
      cancel:
        !allowed.includes(stripHash(details.url)) ||
        details.method !== "GET" ||
        details.resourceType !== "mainFrame",
    });
  });
  isolated.webRequest.onBeforeRedirect((details) => {
    if (details.resourceType === "mainFrame") acceptRedirect(details.redirectURL);
  });
  isolated.webRequest.onBeforeSendHeaders((details, callback) => {
    const requestHeaders = { ...details.requestHeaders };
    for (const name of Object.keys(requestHeaders)) {
      if (name.toLowerCase() === "cookie") delete requestHeaders[name];
    }
    callback({ requestHeaders });
  });
  isolated.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders: Record<string, string[]> = {};
    for (const [name, value] of Object.entries(details.responseHeaders ?? {})) {
      const lower = name.toLowerCase();
      if (lower === "set-cookie" || lower === "content-security-policy") continue;
      responseHeaders[name] = value;
    }
    responseHeaders["Content-Security-Policy"] = [PAGE_POLICY];
    callback({ responseHeaders });
  });

  const window = new BrowserWindow({
    width: 1024,
    height: 768,
    title: `${APP_NAME} · Research`,
    show: false,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      session: isolated,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      javascript: true,
      disableDialogs: true,
      webviewTag: false,
      spellcheck: false,
    },
  });
  const stopDownload = (event: Electron.Event) => event.preventDefault();
  isolated.on("will-download", stopDownload);
  const contents = window.webContents;
  contents.setAudioMuted(true);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.on("will-redirect", (event) => {
    if (!event.isMainFrame || !acceptRedirect(event.url)) event.preventDefault();
  });
  contents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame) event.preventDefault();
  });
  contents.on("login", (event, _details, _auth, callback) => {
    event.preventDefault();
    callback();
  });
  let status = 0;
  contents.on("did-navigate", (_event, _url, httpResponseCode) => {
    status = httpResponseCode;
  });

  // Timeout or cancel (from the load queue): stop loading at once and drop the window.
  const onAbort = () => {
    if (!window.isDestroyed()) window.destroy();
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    try {
      await window.loadURL(target);
    } catch (error) {
      if (signal.aborted) throw abortError(signal);
      throw new Error(redirectError ?? `Could not open the page: ${describe(error)}`);
    }
    if (signal.aborted || window.isDestroyed()) throw abortError(signal);
    const finalUrl = stripHash(contents.getURL());
    if (!allowed.includes(finalUrl)) {
      throw new Error(redirectError ?? "The page tried to go to another address.");
    }
    if (status >= 400) throw new Error(`The page answered HTTP ${status}.`);
    return await task(window, finalUrl, allowed.slice(1));
  } finally {
    signal.removeEventListener("abort", onAbort);
    if (!window.isDestroyed()) window.destroy();
    isolated.removeListener("will-download", stopDownload);
    isolated.webRequest.onBeforeRequest(null);
    isolated.webRequest.onBeforeRedirect(null);
    isolated.webRequest.onBeforeSendHeaders(null);
    isolated.webRequest.onHeadersReceived(null);
    await isolated.clearStorageData().catch(() => undefined);
    await isolated.clearCache().catch(() => undefined);
  }
}

/**
 * A hidden window usually paints (paintWhenInitiallyHidden). Some compositors only produce a frame
 * for a visible window: then the window is shown fully transparent, without focus, and captured.
 */
async function captureHidden(window: BrowserWindow): Promise<Electron.NativeImage> {
  try {
    const image = await window.webContents.capturePage();
    if (!image.isEmpty()) return image;
  } catch {
    // Retried below with a transparent, unfocused window.
  }
  window.setOpacity(0);
  window.setSkipTaskbar(true);
  window.showInactive();
  await new Promise((resolve) => setTimeout(resolve, 150));
  const image = await window.webContents.capturePage();
  if (image.isEmpty()) throw new Error("The page capture came out empty.");
  return image;
}

function exactHttpUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Invalid address.");
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
    throw new Error("Only HTTP(S) pages can be read.");
  }
  url.hash = "";
  return url.href;
}

function stripHash(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = "";
    return url.href;
  } catch {
    return raw;
  }
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error(LOAD_CANCELLED);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
