import { BrowserWindow, session } from "electron";
import { APP_NAME } from "../shared/branding";

export async function readResearchPage(
  runId: string,
  url: string,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  const isolated = session.fromPartition(`research-${runId}`, { cache: false });
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.webRequest.onBeforeRequest((details, callback) => {
    callback({
      cancel:
        details.url !== url || details.method !== "GET" || details.resourceType !== "mainFrame",
    });
  });
  isolated.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": ["default-src 'none'; style-src 'unsafe-inline'; sandbox"],
      },
    });
  });
  const window = new BrowserWindow({
    width: 760,
    height: 540,
    title: `${APP_NAME} · Research`,
    show: false,
    webPreferences: {
      session: isolated,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      disableDialogs: true,
      webviewTag: false,
    },
  });
  const stopDownload = (event: Electron.Event) => event.preventDefault();
  isolated.on("will-download", stopDownload);
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("will-redirect", (event) => event.preventDefault());
  window.webContents.on("login", (event, _details, _auth, callback) => {
    event.preventDefault();
    callback();
  });
  const close = () => {
    if (!window.isDestroyed()) window.destroy();
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    await window.loadURL(url);
    signal.throwIfAborted();
    window.showInactive();
    const text: unknown = await window.webContents.executeJavaScriptInIsolatedWorld(1001, [
      { code: "document.body.innerText.slice(0, 24000)" },
    ]);
    if (typeof text !== "string") throw new Error("Page text is unavailable.");
    return text;
  } finally {
    signal.removeEventListener("abort", close);
    close();
    isolated.removeListener("will-download", stopDownload);
    await isolated.clearStorageData();
  }
}
