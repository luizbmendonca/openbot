import { EventEmitter } from "node:events";
import type { AppUpdater, ProgressInfo, UpdateInfo } from "electron-updater";
import type { UpdateMode, UpdateStatus } from "../shared/ipc";

type UpdateAdapter = Pick<
  AppUpdater,
  | "allowPrerelease"
  | "autoDownload"
  | "autoInstallOnAppQuit"
  | "checkForUpdates"
  | "downloadUpdate"
  | "on"
  | "quitAndInstall"
>;

interface UpdateServiceEvents {
  status: [status: UpdateStatus];
}

interface UpdateServiceOptions {
  currentVersion: string;
  enabled: boolean;
  /** "install" downloads and installs in the app; "notify" only links to the download. */
  mode: UpdateMode;
  beforeInstall: () => Promise<void>;
  /** Notify mode: where people download a version (its release page). */
  downloadUrl: (version: string) => string | null;
  initialCheckDelayMs?: number;
  checkIntervalMs?: number;
}

const DEFAULT_CHECK_INTERVAL = 4 * 60 * 60 * 1_000;
export const UPDATE_CHECK_ERROR = "Couldn’t check for updates. Your data is unchanged.";
export const UPDATE_DOWNLOAD_ERROR = "Couldn’t download the update. Your data is unchanged.";

/**
 * Windows installs updates in the app. The macOS build is ad-hoc signed and cannot replace itself,
 * so it only says a version is available and links to the release. Other platforms: no updates.
 */
export function updateModeFor(platform: NodeJS.Platform): UpdateMode | null {
  if (platform === "win32") return "install";
  if (platform === "darwin") return "notify";
  return null;
}

export class UpdateService extends EventEmitter<UpdateServiceEvents> {
  readonly #updater: UpdateAdapter;
  readonly #options: Required<Omit<UpdateServiceOptions, "beforeInstall">> &
    Pick<UpdateServiceOptions, "beforeInstall">;
  #status: UpdateStatus;
  #checkTimer: ReturnType<typeof setTimeout> | null = null;
  #started = false;

  constructor(updater: UpdateAdapter, options: UpdateServiceOptions) {
    super();
    this.#updater = updater;
    this.#options = {
      ...options,
      initialCheckDelayMs: options.initialCheckDelayMs ?? 12_000,
      checkIntervalMs: options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL,
    };
    this.#status = {
      phase: options.enabled ? "idle" : "unsupported",
      mode: options.mode,
      currentVersion: options.currentVersion,
      availableVersion: null,
      progress: null,
      checkedAt: null,
      message: options.enabled ? null : "Updates are available in installed desktop builds.",
      downloadUrl: null,
    };
  }

  start(scheduleChecks = true): void {
    if (this.#started) return;
    this.#started = true;
    const installs = this.#options.mode === "install";
    // Notify mode never downloads or installs: the macOS build cannot replace itself.
    this.#updater.autoDownload = installs;
    this.#updater.autoInstallOnAppQuit = installs;
    this.#updater.allowPrerelease = false;

    this.#updater.on("checking-for-update", () => {
      this.#setStatus({ phase: "checking", progress: null, message: null });
    });
    this.#updater.on("update-available", (info: UpdateInfo) => {
      this.#setStatus(this.#availablePatch(info.version));
    });
    this.#updater.on("update-not-available", () => {
      this.#setStatus({
        phase: "up-to-date",
        availableVersion: null,
        progress: null,
        checkedAt: new Date().toISOString(),
        message: null,
        downloadUrl: null,
      });
    });
    this.#updater.on("download-progress", (progress: ProgressInfo) => {
      if (!installs) return;
      this.#setStatus({ phase: "downloading", progress: clampProgress(progress.percent) });
    });
    this.#updater.on("update-downloaded", (info: UpdateInfo) => {
      if (!installs) return;
      this.#setStatus({
        phase: "ready",
        availableVersion: info.version,
        progress: 100,
        message: null,
      });
    });
    this.#updater.on("error", () => this.#setError());

    if (scheduleChecks && this.#options.enabled) {
      this.#scheduleCheck(this.#options.initialCheckDelayMs);
    }
  }

  getStatus(): UpdateStatus {
    return { ...this.#status };
  }

  async checkForUpdates(): Promise<UpdateStatus> {
    if (!this.#options.enabled) return this.getStatus();
    if (
      this.#status.phase === "checking" ||
      this.#status.phase === "downloading" ||
      this.#status.phase === "ready" ||
      this.#status.phase === "installing"
    ) {
      return this.getStatus();
    }
    this.#setStatus({ phase: "checking", progress: null, message: null });
    try {
      const result = await this.#updater.checkForUpdates();
      // An automatic download reports its failure through the "error" event.
      result?.downloadPromise?.catch(() => undefined);
      if (this.getStatus().phase === "checking") {
        this.#setStatus(
          result?.isUpdateAvailable
            ? this.#availablePatch(result.updateInfo.version)
            : {
                phase: "up-to-date",
                availableVersion: null,
                checkedAt: new Date().toISOString(),
                downloadUrl: null,
              },
        );
      }
    } catch {
      this.#setError();
    } finally {
      this.#scheduleCheck(this.#options.checkIntervalMs);
    }
    return this.getStatus();
  }

  /** Install mode only: retries a download that did not start on its own. */
  async downloadUpdate(): Promise<UpdateStatus> {
    if (this.#options.mode !== "install" || this.#status.phase !== "available") {
      return this.getStatus();
    }
    this.#setStatus({ phase: "downloading", progress: 0, message: null });
    try {
      await this.#updater.downloadUpdate();
    } catch {
      this.#setError();
    }
    return this.getStatus();
  }

  async installUpdate(): Promise<void> {
    if (this.#options.mode !== "install") {
      throw new Error("This build cannot install updates; download the new version instead.");
    }
    if (this.#status.phase !== "ready") throw new Error("An update is not ready to install.");
    this.#setStatus({ phase: "installing", message: null });
    await this.#options.beforeInstall();
    this.#updater.quitAndInstall(false, true);
  }

  stop(): void {
    if (this.#checkTimer) clearTimeout(this.#checkTimer);
    this.#checkTimer = null;
  }

  #scheduleCheck(delayMs: number): void {
    if (this.#checkTimer) clearTimeout(this.#checkTimer);
    this.#checkTimer = setTimeout(() => void this.checkForUpdates(), delayMs);
    this.#checkTimer.unref?.();
  }

  #availablePatch(version: string): Partial<UpdateStatus> {
    const checkedAt = new Date().toISOString();
    if (this.#options.mode === "notify") {
      return {
        phase: "available",
        availableVersion: version,
        progress: null,
        checkedAt,
        message: null,
        downloadUrl: this.#options.downloadUrl(version),
      };
    }
    // Install mode downloads on its own (autoDownload); the download starts with the check.
    return {
      phase: "downloading",
      availableVersion: version,
      progress: 0,
      checkedAt,
      message: null,
      downloadUrl: null,
    };
  }

  #setError(): void {
    const downloading = this.#status.phase === "downloading";
    this.#setStatus({
      phase: "error",
      progress: null,
      checkedAt: new Date().toISOString(),
      message: downloading ? UPDATE_DOWNLOAD_ERROR : UPDATE_CHECK_ERROR,
    });
  }

  #setStatus(patch: Partial<UpdateStatus>): void {
    this.#status = { ...this.#status, ...patch };
    this.emit("status", this.getStatus());
  }
}

function clampProgress(value: number): number {
  return Math.max(0, Math.min(100, Number.isFinite(value) ? Math.round(value) : 0));
}
