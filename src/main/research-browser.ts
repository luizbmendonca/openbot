import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BrowserWindow, session } from "electron";
import { APP_NAME } from "../shared/branding";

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

export interface ResearchReader {
  /** `finalUrl` is the address the text came from after redirects. */
  readPage: (input: {
    runId: string;
    url: string;
  }) => Promise<{ text: string; title?: string; finalUrl: string }>;
  capturePage: (input: { runId: string; url: string }) => Promise<{ path: string }>;
}

/**
 * The app's reader: an isolated, non-persistent session per run that only lets GET main-frame
 * requests to the asked URL through, plus at most RESEARCH_READER_MAX_REDIRECTS http(s) server
 * redirects. Subresources, page navigations, popups, downloads, permissions, cookies and page
 * scripts are blocked.
 */
export function createResearchReader(options: ResearchReaderOptions): ResearchReader {
  const timeoutMs = options.timeoutMs ?? RESEARCH_READER_TIMEOUT_MS;
  // One load per run at a time: the session's request filter allows exactly one URL.
  const queues = new Map<string, Promise<unknown>>();
  const serialized = <T>(runId: string, task: () => Promise<T>): Promise<T> => {
    const previous = queues.get(runId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    queues.set(runId, next);
    void next
      .catch(() => undefined)
      .finally(() => {
        if (queues.get(runId) === next) queues.delete(runId);
      });
    return next;
  };

  return {
    readPage: ({ runId, url }) =>
      serialized(runId, () =>
        withIsolatedPage(runId, url, timeoutMs, async (window, finalUrl) => {
          const text: unknown = await window.webContents.executeJavaScriptInIsolatedWorld(1001, [
            {
              code: `(document.body ? document.body.innerText : "").slice(0, ${RESEARCH_READER_MAX_TEXT})`,
            },
          ]);
          if (typeof text !== "string") throw new Error("The page text is not available.");
          const title = window.webContents.getTitle().trim();
          return title && title !== url && title !== finalUrl
            ? { text, title, finalUrl }
            : { text, finalUrl };
        }),
      ),
    capturePage: ({ runId, url }) =>
      serialized(runId, () =>
        withIsolatedPage(runId, url, timeoutMs, async (window) => {
          const image = await captureHidden(window);
          const folder = join(options.researchRoot, runId);
          await mkdir(folder, { recursive: true });
          const name = `${createHash("sha256").update(url).digest("hex").slice(0, 24)}.png`;
          const path = join(folder, name);
          await writeFile(path, image.toPNG());
          return { path };
        }),
      ),
  };
}

async function withIsolatedPage<T>(
  runId: string,
  url: string,
  timeoutMs: number,
  task: (window: BrowserWindow, finalUrl: string) => Promise<T>,
): Promise<T> {
  if (!SAFE_RUN_ID.test(runId)) throw new Error("Invalid research.");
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

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("The page took too long to load.")), timeoutMs);
  });
  try {
    return await Promise.race([
      (async () => {
        try {
          await window.loadURL(target);
        } catch (error) {
          throw new Error(redirectError ?? `Could not open the page: ${describe(error)}`);
        }
        const finalUrl = stripHash(contents.getURL());
        if (!allowed.includes(finalUrl)) {
          throw new Error(redirectError ?? "The page tried to go to another address.");
        }
        if (status >= 400) throw new Error(`The page answered HTTP ${status}.`);
        return task(window, finalUrl);
      })(),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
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

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
