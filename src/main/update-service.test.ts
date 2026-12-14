// @vitest-environment node

import { EventEmitter } from "node:events";
import type { AppUpdater } from "electron-updater";
import { describe, expect, it, vi } from "vitest";
import type { UpdateMode } from "../shared/ipc";
import {
  UPDATE_CHECK_ERROR,
  UPDATE_DOWNLOAD_ERROR,
  UpdateService,
  updateModeFor,
} from "./update-service";

class FakeUpdater extends EventEmitter {
  autoDownload = true;
  autoInstallOnAppQuit = false;
  allowPrerelease = true;
  checkForUpdates = vi.fn(async () => null);
  downloadUpdate = vi.fn(async () => [] as string[]);
  quitAndInstall = vi.fn();
}

const releasePage = (version: string) =>
  `https://github.com/luizbmendonca/openbot/releases/tag/v${version}`;

function createService(
  updater: FakeUpdater,
  beforeInstall = vi.fn(async () => undefined),
  mode: UpdateMode = "install",
) {
  return new UpdateService(updater as unknown as AppUpdater, {
    currentVersion: "0.1.0",
    enabled: true,
    mode,
    beforeInstall,
    downloadUrl: releasePage,
  });
}

describe("UpdateService", () => {
  it("downloads an available update on its own and installs it on restart (install mode)", async () => {
    const updater = new FakeUpdater();
    const beforeInstall = vi.fn(async () => undefined);
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit("checking-for-update");
      updater.emit("update-available", { version: "0.1.1" });
      return null;
    });
    const service = createService(updater, beforeInstall);
    service.start(false);

    expect(updater.autoDownload).toBe(true);
    expect(updater.autoInstallOnAppQuit).toBe(true);
    expect(updater.allowPrerelease).toBe(false);

    await service.checkForUpdates();
    expect(service.getStatus()).toMatchObject({
      phase: "downloading",
      mode: "install",
      currentVersion: "0.1.0",
      availableVersion: "0.1.1",
      progress: 0,
      downloadUrl: null,
    });

    updater.emit("download-progress", { percent: 42.4 });
    expect(service.getStatus()).toMatchObject({ phase: "downloading", progress: 42 });
    updater.emit("update-downloaded", { version: "0.1.1" });
    expect(service.getStatus()).toMatchObject({
      phase: "ready",
      availableVersion: "0.1.1",
      progress: 100,
    });

    await service.installUpdate();
    expect(beforeInstall).toHaveBeenCalledOnce();
    expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true);
  });

  it("reports a failed automatic download (install mode)", async () => {
    const updater = new FakeUpdater();
    updater.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: "0.1.1" },
    } as never);
    const service = createService(updater);
    service.start(false);
    await service.checkForUpdates();
    expect(service.getStatus().phase).toBe("downloading");

    updater.emit("error", new Error("socket hang up"));
    expect(service.getStatus()).toMatchObject({ phase: "error", message: UPDATE_DOWNLOAD_ERROR });
  });

  it("only links to the release page in notify mode, never downloading or installing", async () => {
    const updater = new FakeUpdater();
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit("checking-for-update");
      updater.emit("update-available", { version: "0.2.0" });
      return null;
    });
    const service = createService(
      updater,
      vi.fn(async () => undefined),
      "notify",
    );
    service.start(false);

    expect(updater.autoDownload).toBe(false);
    expect(updater.autoInstallOnAppQuit).toBe(false);

    await service.checkForUpdates();
    expect(service.getStatus()).toMatchObject({
      phase: "available",
      mode: "notify",
      availableVersion: "0.2.0",
      downloadUrl: "https://github.com/luizbmendonca/openbot/releases/tag/v0.2.0",
    });

    // Events a download would emit are ignored; no download or install ever starts.
    updater.emit("download-progress", { percent: 50 });
    updater.emit("update-downloaded", { version: "0.2.0" });
    expect(service.getStatus().phase).toBe("available");
    expect((await service.downloadUpdate()).phase).toBe("available");
    await expect(service.installUpdate()).rejects.toThrow(/cannot install/);
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it("reads an available version from the check result in notify mode", async () => {
    const updater = new FakeUpdater();
    updater.checkForUpdates.mockResolvedValueOnce({
      isUpdateAvailable: true,
      updateInfo: { version: "0.3.0" },
    } as never);
    const service = createService(
      updater,
      vi.fn(async () => undefined),
      "notify",
    );
    service.start(false);

    await service.checkForUpdates();
    expect(service.getStatus()).toMatchObject({
      phase: "available",
      availableVersion: "0.3.0",
      downloadUrl: releasePage("0.3.0"),
    });
  });

  it("surfaces up-to-date and recoverable error states", async () => {
    const updater = new FakeUpdater();
    updater.checkForUpdates
      .mockImplementationOnce(async () => {
        updater.emit("update-not-available", { version: "0.1.0" });
        return null;
      })
      .mockRejectedValueOnce(new Error("network details that should not reach the renderer"));
    const service = createService(updater);
    service.start(false);

    await service.checkForUpdates();
    expect(service.getStatus()).toMatchObject({ phase: "up-to-date", availableVersion: null });

    await service.checkForUpdates();
    expect(service.getStatus()).toMatchObject({
      phase: "error",
      message: UPDATE_CHECK_ERROR,
    });
  });

  it("does not contact the update provider from an unsupported build", async () => {
    const updater = new FakeUpdater();
    const service = new UpdateService(updater as unknown as AppUpdater, {
      currentVersion: "0.1.0",
      enabled: false,
      mode: "notify",
      beforeInstall: vi.fn(async () => undefined),
      downloadUrl: releasePage,
    });
    service.start(false);

    expect((await service.checkForUpdates()).phase).toBe("unsupported");
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
  });
});

describe("updateModeFor", () => {
  it.each([
    ["darwin", "notify"],
    ["win32", "install"],
    ["linux", null],
  ] as const)("uses %s mode %s", (platform, expected) => {
    expect(updateModeFor(platform)).toBe(expected);
  });
});
