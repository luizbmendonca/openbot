import { writeFile } from "node:fs/promises";
import { arch, homedir, release as osRelease } from "node:os";
import { join } from "node:path";
import { app, type BrowserWindow, dialog } from "electron";
import type { AgentService } from "../backend/agent-service";
import { workspaceRootFor } from "../backend/bot-store";
import type { BrowserHost } from "../backend/browser-host";
import { systemTimeZone } from "../backend/memory/clock";
import { memoryStats } from "../backend/memory/profile";
import { MemoryWorkStore } from "../backend/memory/work-store";
import { APP_NAME } from "../shared/branding";
import type { ExportResult, RestoreResult } from "../shared/ipc";
import {
  BackupError,
  backupSavedDetail,
  runRestoreFlow,
  writeProfileBackup,
} from "./profile-backup";
import type { UpdateService } from "./update-service";

interface MaintenanceContext {
  service: AgentService;
  browser: BrowserHost;
  updater: UpdateService;
  parentWindow: BrowserWindow | null;
}

/** Saves a complete profile backup (format 2): see profile-backup.ts and docs/PROFILE.md. */
export async function exportProfileBackup(
  context: Pick<MaintenanceContext, "parentWindow">,
): Promise<ExportResult> {
  const destination = await chooseExportDestination(
    context.parentWindow,
    `${APP_NAME}-backup-${new Date().toISOString().slice(0, 10)}.zip`,
    [{ name: "ZIP archive", extensions: ["zip"] }],
  );
  if (!destination) return { saved: false };
  let summary: Awaited<ReturnType<typeof writeProfileBackup>>;
  try {
    summary = await writeProfileBackup(destination, {
      userDataDir: app.getPath("userData"),
      workspaceRoot: workspaceRootFor(homedir()),
      appVersion: app.getVersion(),
      platform: process.platform,
    });
  } catch (error) {
    if (error instanceof BackupError) throw new Error(error.message);
    throw error;
  }
  await showMessage(context.parentWindow, {
    type: "info",
    message: "Backup saved",
    // Names whose memory was left out (too large, or it could not be copied), then the rest.
    detail: backupSavedDetail(summary),
    buttons: ["OK"],
  });
  return { saved: true };
}

/**
 * Restore from backup…: pick a ZIP, check it, confirm, then relaunch. The swap happens at the
 * next launch, before any store opens (applyPendingRestore in index.ts).
 */
export async function restoreProfileBackup(
  context: Pick<MaintenanceContext, "parentWindow"> & { prepareForShutdown: () => Promise<void> },
): Promise<RestoreResult> {
  const parent = context.parentWindow;
  const result = await runRestoreFlow(
    {
      userDataDir: app.getPath("userData"),
      workspaceRoot: workspaceRootFor(homedir()),
      currentVersion: app.getVersion(),
    },
    {
      chooseBackup: async () => {
        const options: Electron.OpenDialogOptions = {
          title: "Restore from backup",
          defaultPath: app.getPath("documents"),
          filters: [{ name: "ZIP archive", extensions: ["zip"] }],
          properties: ["openFile"],
        };
        const picked = parent
          ? await dialog.showOpenDialog(parent, options)
          : await dialog.showOpenDialog(options);
        return picked.canceled ? null : (picked.filePaths[0] ?? null);
      },
      confirm: async (text) => {
        const { response } = await showMessage(parent, {
          type: "warning",
          message: text.message,
          detail: text.detail,
          buttons: ["Restore and restart", "Cancel"],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        });
        return response === 0;
      },
      showRefusal: async (text) => {
        await showMessage(parent, {
          type: "warning",
          message: text.message,
          detail: text.detail,
          buttons: ["OK"],
        });
      },
      relaunch: async () => {
        await context.prepareForShutdown();
        app.relaunch();
        app.exit(0);
      },
    },
  );
  return { started: result.started };
}

function showMessage(
  parent: BrowserWindow | null,
  options: Electron.MessageBoxOptions,
): Promise<Electron.MessageBoxReturnValue> {
  return parent && !parent.isDestroyed()
    ? dialog.showMessageBox(parent, options)
    : dialog.showMessageBox(options);
}

export async function exportDiagnostics(
  context: Pick<MaintenanceContext, "service" | "browser" | "updater" | "parentWindow">,
): Promise<ExportResult> {
  const destination = await chooseExportDestination(
    context.parentWindow,
    `${APP_NAME}-diagnostics-${new Date().toISOString().slice(0, 10)}.json`,
    [{ name: "JSON document", extensions: ["json"] }],
  );
  if (!destination) return { saved: false };

  const status = context.service.getStatus();
  const bots = context.service.listBots();
  const queueCounts = bots.map((bot) => {
    const queue = context.service.listQueue(bot.id);
    return {
      botId: bot.id,
      paused: queue.paused,
      deliveries: Object.fromEntries(
        ["queued", "starting", "running", "completed", "failed", "interrupted", "cancelled"].map(
          (deliveryStatus) => [
            deliveryStatus,
            queue.deliveries.filter((delivery) => delivery.status === deliveryStatus).length,
          ],
        ),
      ),
    };
  });
  const update = context.updater.getStatus();
  // Counts only, read without opening any registro for writing. What cannot be read is counted,
  // never a reason to fail the export.
  const memory = await memoryStats(app.getPath("userData")).catch(() => ({
    agents: 0,
    events: 0,
    notes: 0,
    bytes: 0,
    unreadable: 1,
  }));
  const upkeep = await new MemoryWorkStore(app.getPath("userData"), {
    now: Date.now,
    timeZone: systemTimeZone(),
  }).read();
  const diagnostics = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    application: {
      version: app.getVersion(),
      packaged: app.isPackaged,
      platform: process.platform,
      architecture: arch(),
      osRelease: osRelease(),
      electron: process.versions.electron,
      chromium: process.versions.chrome,
      node: process.versions.node,
    },
    agent: {
      phase: status.phase,
      cliVersion: status.cliVersion,
      authentication: status.auth.kind,
      capabilities: status.capabilities,
      fullAccess: status.fullAccess,
      botCount: bots.length,
      queues: queueCounts,
    },
    browser: {
      tabCount: context.browser.listTabs().length,
      activeControlCount: context.browser.getControlState().sessions.length,
    },
    // Agent memory in numbers, each field named here so that nothing else can ever ride along:
    // no agent id or name, no text, no path. `agents` counts the records of standalone threads too.
    memory: {
      agents: memory.agents,
      events: memory.events,
      notes: memory.notes,
      bytes: memory.bytes,
      unreadable: memory.unreadable,
      // Null when the file that counts them cannot be read.
      upkeepRunsToday: upkeep.usable ? upkeep.runs.length : null,
    },
    update: {
      phase: update.phase,
      currentVersion: update.currentVersion,
      availableVersion: update.availableVersion,
      progress: update.progress,
      checkedAt: update.checkedAt,
    },
    privacy:
      "Contains no conversations, URLs, email addresses, tokens, file contents, file paths, or raw error messages.",
  };
  await writeFile(destination, `${JSON.stringify(diagnostics, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return { saved: true };
}

async function chooseExportDestination(
  parentWindow: BrowserWindow | null,
  defaultName: string,
  filters: Electron.FileFilter[],
): Promise<string | null> {
  const options: Electron.SaveDialogOptions = {
    defaultPath: join(app.getPath("documents"), defaultName),
    filters,
    showsTagField: false,
  };
  const result = parentWindow
    ? await dialog.showSaveDialog(parentWindow, options)
    : await dialog.showSaveDialog(options);
  return result.canceled || !result.filePath ? null : result.filePath;
}
