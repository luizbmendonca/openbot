import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  Menu,
  Notification,
  net,
  type OpenDialogOptions,
  protocol,
  safeStorage,
  session,
  shell,
  systemPreferences,
} from "electron";
import electronUpdater from "electron-updater";
import { pdfTextReader } from "../backend/agent-context-pdf";
import { AgentContextService } from "../backend/agent-context-service";
import { AgentContextStore } from "../backend/agent-context-store";
import { AgentService } from "../backend/agent-service";
import { BotStore, workspaceRootFor } from "../backend/bot-store";
import { BrowserHost } from "../backend/browser-host";
import { CATALOG_ANSWER_REFUSED } from "../backend/connections/connections-service";
import {
  type ManualRequestLike,
  manualRedirectFetch,
} from "../backend/connections/manual-redirect-fetch";
import { redactText } from "../backend/connections/redact";
import { fanOut } from "../backend/fan-out";
import { GmailSmtp, gmailEndpoints, ImapSentMailbox } from "../backend/gmail-transport";
import { createGroupActionPort, GROUP_DYNAMIC_TOOLS } from "../backend/group-actions";
import { GroupService } from "../backend/group-service";
import { GroupStore } from "../backend/group-store";
import { MailboxStore } from "../backend/mailbox-store";
import { PublicationService } from "../backend/publication-service";
import { PublicationStore } from "../backend/publication-store";
import { ResearchConversations } from "../backend/research-conversations";
import { ResearchService } from "../backend/research-service";
import { ResearchConversationStore, ResearchStore } from "../backend/research-store";
import { RoutineEmailBridge } from "../backend/routine-email";
import { RoutineService } from "../backend/routine-service";
import { RoutineStore } from "../backend/routine-store";
import { safeStorageVault } from "../backend/secret-vault";
import { WorkflowEmailBridge } from "../backend/workflow-email";
import { WorkflowObserver } from "../backend/workflow-observer";
import { WorkflowService } from "../backend/workflow-service";
import { WorkflowStepConversations } from "../backend/workflow-step-conversations";
import { WorkflowStore } from "../backend/workflow-store";
import { APP_NAME, RELEASE_REPOSITORY } from "../shared/branding";
import {
  type AgentEvent,
  type AgentProviderId,
  type AppInfo,
  type AppOrigin,
  type AppSetupState,
  type BrowserBounds,
  type BrowserOpenInput,
  type BrowserVisibilityInput,
  type CancelQueuedMessageInput,
  type DirectConfigureInput,
  type DirectSecretInput,
  type ExternalDestination,
  type ImportAttachmentsInput,
  type InterruptTurnInput,
  IPC_CHANNELS,
  isMessageReaction,
  type MacPermissionId,
  type MacPermissionsState,
  type OpenAttachmentInput,
  type RespondToPromptInput,
  type SendMessageInput,
  type SetQueuePausedInput,
} from "../shared/ipc";
import { isAgentProviderId, isLazyProvider, providerLabel } from "../shared/providers";
import type { RoutineDraft } from "../shared/routines";
import { registerAgentContextHandlers } from "./agent-context-ipc";
import { AgentInitializationGate } from "./agent-initialization";
import { notificationForAgentEvent } from "./agent-notifications";
import { parseConfirmSetup, parseDraftSetup, parseSaveSetupStep } from "./agent-setup-input";
import { isReleasePageUrl, readAppOrigin, releasePageUrl } from "./app-origin";
import { conversationReplies } from "./conversation-replies";
import { registerGroupHandlers } from "./group-ipc";
import { createGroupAgentPorts } from "./group-ports";
import {
  exportDiagnostics,
  exportProfileBackup,
  restoreProfileBackup,
} from "./maintenance-service";
import { applyPendingRestore, type RestoreOutcome } from "./profile-backup";
import {
  BROWSER_STATE_FILE,
  inspectProfile,
  newerProfileMessage,
  type ProfileInspection,
  SETUP_FILE,
  snapshotBeforeUpgrade,
  writeProfileManifest,
} from "./profile-compat";
import { createResearchReader } from "./research-browser";
import { registerResearchHandlers } from "./research-ipc";
import { readSetupState, writeSetupState } from "./setup-store";
import { parseConvertThread, parseCreateThread, parseSetThreadAgent } from "./thread-input";
import { handleTrusted } from "./trusted-ipc";
import { isTrustedRendererUrl } from "./trusted-renderer";
import { parseUpdateBot } from "./update-bot-input";
import { UpdateService, updateModeFor } from "./update-service";
import { resolveUserDataPath } from "./user-data";
import { registerWorkflowHandlers } from "./workflow-ipc";
import { WorkflowStartGate } from "./workflow-start";

// Unpackaged only: OPENBOT_DEV_APP_NAME gives a dev copy its own name, and with it its own
// keychain item ("<name> Safe Storage"), so it never asks for the installed app's key.
app.setName(
  !app.isPackaged && process.env.OPENBOT_DEV_APP_NAME?.trim()
    ? process.env.OPENBOT_DEV_APP_NAME.trim()
    : APP_NAME,
);
// Pin userData before anything reads it: the default would follow the new product name.
// Unpackaged only: --user-data-dir and OPENBOT_USER_DATA_DIR select another folder (tests, E2E).
app.setPath(
  "userData",
  resolveUserDataPath({
    appDataPath: app.getPath("appData"),
    isPackaged: app.isPackaged,
    userDataDirSwitch: app.commandLine.getSwitchValue("user-data-dir"),
    environmentOverride: process.env.OPENBOT_USER_DATA_DIR,
  }),
);
app.enableSandbox();
if (process.platform === "win32") app.setAppUserModelId("app.openbot.desktop");
const hasSingleInstanceLock = app.requestSingleInstanceLock();
// Prepared by scripts/prepare-bastion-assets.ts; absent when the brand art was not downloaded.
const applicationIcon = app.isPackaged
  ? join(process.resourcesPath, "bastion", "icon.png")
  : join(app.getAppPath(), "build", "bastion", "renderer", "icon.png");
protocol.registerSchemesAsPrivileged([
  {
    scheme: "openbot-app",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
  {
    scheme: "openbot-attachment",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);

let mainWindow: BrowserWindow | null = null;
let browserHost: BrowserHost | null = null;
let agentService: AgentService | null = null;
let mailboxStore: MailboxStore | null = null;
let routineService: RoutineService | null = null;
let researchService: ResearchService | null = null;
let researchConversations: ResearchConversations | null = null;
let workflowService: WorkflowService | null = null;
let workflowSessions: WorkflowStepConversations | null = null;
let publicationService: PublicationService | null = null;
let groupService: GroupService | null = null;
let updateService: UpdateService | null = null;
/** Read once at boot from app-update.yml; null in development builds. */
let appOrigin: AppOrigin | null = null;
let isQuitting = false;
let shutdownStarted = false;

const EXTERNAL_DESTINATIONS: Record<ExternalDestination, string> = {
  "agent-setup": `https://github.com/${RELEASE_REPOSITORY.owner}/${RELEASE_REPOSITORY.repo}/blob/main/docs/TROUBLESHOOTING.md`,
  feedback: `https://x.com/intent/post?text=${encodeURIComponent(`Feedback for ${APP_NAME} @norbertbodziony: `)}`,
  message: "https://x.com/norbertbodziony",
};

function configureContentSecurityPolicy(): void {
  const developmentSources = app.isPackaged ? "" : " http://localhost:* ws://localhost:*";
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: openbot-attachment: https:",
    "font-src 'self' data:",
    `connect-src 'self'${developmentSources}`,
    "object-src 'none'",
    "frame-src 'self' openbot-attachment:",
    "base-uri 'none'",
  ].join("; ");

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [policy],
      },
    });
  });
}

function registerIpcHandlers(
  service: AgentService,
  mailbox: MailboxStore,
  browser: BrowserHost,
  updater: UpdateService,
  setupFile: string,
  initializeAgent: () => Promise<void>,
): void {
  handleTrusted(IPC_CHANNELS.getAppInfo, (): AppInfo => {
    const platform = process.platform;
    if (platform !== "darwin" && platform !== "win32" && platform !== "linux") {
      throw new Error(`Unsupported desktop platform: ${platform}`);
    }
    return { name: app.getName(), version: app.getVersion(), platform, origin: appOrigin };
  });
  handleTrusted(IPC_CHANNELS.getSetupState, () => readSetupState(setupFile));
  handleTrusted(IPC_CHANNELS.saveSetup, async (input: unknown): Promise<AppSetupState> => {
    const preferredProvider = parseProvider(input);
    if (isLazyProvider(preferredProvider)) {
      // Copilot, Gemini and Grok connect lazily; check now so a provider that cannot run is never the default.
      await initializeAgent();
      const status = await service.checkProvider(preferredProvider);
      if (status.state !== "available") {
        throw new Error(status.message ?? `${providerLabel(preferredProvider)} is not ready.`);
      }
    }
    const state = await writeSetupState(setupFile, preferredProvider);
    await service.setPreferredProvider(preferredProvider);
    await initializeAgent();
    return state;
  });
  handleTrusted(IPC_CHANNELS.getMacPermissions, readMacPermissions);
  handleTrusted(IPC_CHANNELS.requestMacPermission, (permission: unknown) =>
    requestMacPermission(parseMacPermission(permission)),
  );
  handleTrusted(IPC_CHANNELS.openExternal, (destination: unknown) => {
    if (destination !== "agent-setup" && destination !== "feedback" && destination !== "message") {
      throw new Error("Unknown external destination.");
    }
    return shell.openExternal(EXTERNAL_DESTINATIONS[destination]);
  });
  handleTrusted(IPC_CHANNELS.openUrl, (value: unknown) => {
    const url = new URL(requireString(value, "URL"));
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("Only HTTP(S) links can open in the external browser.");
    }
    return shell.openExternal(url.toString());
  });
  handleTrusted(IPC_CHANNELS.updateGetStatus, () => updater.getStatus());
  handleTrusted(IPC_CHANNELS.updateCheck, () => updater.checkForUpdates());
  handleTrusted(IPC_CHANNELS.updateDownload, () => updater.downloadUpdate());
  handleTrusted(IPC_CHANNELS.updateInstall, () => updater.installUpdate());
  handleTrusted(IPC_CHANNELS.updateOpenDownload, () => openUpdateDownload(updater));
  handleTrusted(IPC_CHANNELS.maintenanceExportData, () =>
    exportProfileBackup({ parentWindow: mainWindow }),
  );
  handleTrusted(IPC_CHANNELS.maintenanceRestoreData, () =>
    restoreProfileBackup({ parentWindow: mainWindow, prepareForShutdown }),
  );
  handleTrusted(IPC_CHANNELS.maintenanceExportDiagnostics, () =>
    exportDiagnostics({ service, browser, updater, parentWindow: mainWindow }),
  );

  handleTrusted(IPC_CHANNELS.agentGetStatus, () => service.getStatus());
  handleTrusted(IPC_CHANNELS.agentGetUsage, () => service.getUsage());
  handleTrusted(IPC_CHANNELS.agentListModels, () => service.listModels());
  handleTrusted(IPC_CHANNELS.agentListBots, () => service.listBots());
  handleTrusted(IPC_CHANNELS.agentCreateBot, () => service.createBot());
  handleTrusted(IPC_CHANNELS.agentUpdateBot, (input: unknown) =>
    service.updateBot(parseUpdateBot(input)),
  );
  handleTrusted(IPC_CHANNELS.agentSaveSetupStep, (input: unknown) =>
    service.saveSetupStep(parseSaveSetupStep(input)),
  );
  handleTrusted(IPC_CHANNELS.agentConfirmSetup, (input: unknown) =>
    service.confirmSetup(parseConfirmSetup(input)),
  );
  handleTrusted(IPC_CHANNELS.agentDraftSetup, (input: unknown) =>
    service.draftSetup(parseDraftSetup(input)),
  );
  handleTrusted(IPC_CHANNELS.agentDeleteBot, (botId: unknown) =>
    service.deleteBot(requireString(botId, "botId")),
  );
  handleTrusted(IPC_CHANNELS.agentCreateThread, (input: unknown) =>
    service.createThread(parseCreateThread(input)),
  );
  handleTrusted(IPC_CHANNELS.agentSetThreadAgent, (input: unknown) =>
    service.setThreadAgent(parseSetThreadAgent(input)),
  );
  handleTrusted(IPC_CHANNELS.agentConvertThread, (input: unknown) =>
    service.convertThread(parseConvertThread(input)),
  );
  handleTrusted(IPC_CHANNELS.agentDeleteThread, (botId: unknown) =>
    service.deleteThread(requireString(botId, "botId")),
  );
  handleTrusted(IPC_CHANNELS.agentReadConversation, (botId: unknown) =>
    service.readConversation(requireString(botId, "botId")),
  );
  handleTrusted(IPC_CHANNELS.agentSendMessage, (input: unknown) =>
    service.sendMessage(parseSendMessage(input)),
  );
  handleTrusted(IPC_CHANNELS.agentSetMessageReaction, (input: unknown) => {
    const parsed = parseMessageReaction(input);
    return service.setMessageReaction(parsed);
  });
  handleTrusted(IPC_CHANNELS.agentChooseAttachments, async () => {
    const paths = await chooseFiles();
    return paths.length > 0 ? service.prepareAttachments(paths) : [];
  });
  handleTrusted(IPC_CHANNELS.agentImportAttachments, (input: unknown) => {
    const parsed = parseImportAttachments(input);
    return service.prepareImportedAttachments(parsed.paths, parsed.data);
  });
  handleTrusted(IPC_CHANNELS.agentDiscardDraftAttachment, (attachmentId: unknown) =>
    service.discardDraftAttachment(requireString(attachmentId, "attachmentId")),
  );
  handleTrusted(IPC_CHANNELS.agentOpenAttachment, async (input: unknown) => {
    const parsed = parseOpenAttachment(input);
    const attachment = await mailbox.resolveAttachment(parsed.attachmentId);
    if (!attachment) throw new Error("Attachment was not found.");
    if (parsed.action === "reveal") {
      shell.showItemInFolder(attachment.path);
      return;
    }
    const error = await shell.openPath(attachment.path);
    if (error) throw new Error(error);
  });
  handleTrusted(IPC_CHANNELS.agentListQueue, (botId: unknown) =>
    service.listQueue(requireString(botId, "botId")),
  );
  handleTrusted(IPC_CHANNELS.agentCancelQueuedMessage, (input: unknown) => {
    const parsed = parseCancelQueuedMessage(input);
    return service.cancelQueuedMessage(parsed.botId, parsed.deliveryId);
  });
  handleTrusted(IPC_CHANNELS.agentSetQueuePaused, (input: unknown) => {
    const parsed = parseSetQueuePaused(input);
    return service.setQueuePaused(parsed.botId, parsed.paused);
  });
  handleTrusted(IPC_CHANNELS.agentInterrupt, (input: unknown) => {
    const parsed = parseInterrupt(input);
    return service.interrupt(parsed.botId, parsed.turnId);
  });
  handleTrusted(IPC_CHANNELS.agentRespondToPrompt, (input: unknown) =>
    service.respondToPrompt(parsePromptResponse(input)),
  );
  handleTrusted(IPC_CHANNELS.agentSwitchToFallback, (botId: unknown) =>
    service.switchToFallback(requireString(botId, "botId")),
  );
  handleTrusted(IPC_CHANNELS.agentResendAfterFallback, (input: unknown) => {
    if (!isObject(input)) throw new Error("Invalid resend request.");
    return service.resendAfterFallback(
      requireString(input.botId, "botId"),
      requireString(input.deliveryId, "deliveryId"),
    );
  });
  handleTrusted(IPC_CHANNELS.agentDismissFallbackOffer, (botId: unknown) =>
    service.dismissFallbackOffer(requireString(botId, "botId")),
  );
  handleTrusted(IPC_CHANNELS.agentRetryProvider, (provider: unknown) =>
    service.checkProvider(parseProviderId(provider)),
  );

  handleTrusted(IPC_CHANNELS.connectionsList, () => service.listConnections());
  handleTrusted(IPC_CHANNELS.connectionsTest, (connectionId: unknown) =>
    service.testConnection(requireString(connectionId, "connectionId")),
  );
  handleTrusted(IPC_CHANNELS.connectionsStartSetup, () => service.startConnectionSetup());
  handleTrusted(IPC_CHANNELS.connectionsSendSetupMessage, (text: unknown) =>
    service.sendConnectionSetupMessage(requireString(text, "text")),
  );
  handleTrusted(IPC_CHANNELS.connectionsConfirmProposal, (proposalId: unknown, itemIds: unknown) =>
    service.confirmConnectionProposal(
      requireString(proposalId, "proposalId"),
      parseOptionalItemIds(itemIds),
    ),
  );
  handleTrusted(IPC_CHANNELS.connectionsCloseSetup, () => service.closeConnectionSetup());
  handleTrusted(IPC_CHANNELS.connectionsListOrigins, () => service.listConnectionOrigins());
  handleTrusted(IPC_CHANNELS.connectionsPreviewOrigin, (originId: unknown, keys: unknown) =>
    service.previewConnectionOrigin(
      requireString(originId, "originId"),
      parseOptionalItemIds(keys),
    ),
  );
  handleTrusted(IPC_CHANNELS.connectionsCancelProposal, (proposalId: unknown) =>
    service.cancelConnectionProposal(requireString(proposalId, "proposalId")),
  );
  handleTrusted(IPC_CHANNELS.connectionsCurrentProposal, () => service.currentConnectionProposal());
  handleTrusted(IPC_CHANNELS.connectionsConfirmCommands, (proposalId: unknown) =>
    service.confirmConnectionCommands(requireString(proposalId, "proposalId")),
  );
  handleTrusted(IPC_CHANNELS.connectionsReviewOrigin, (connectionId: unknown) =>
    service.reviewConnectionOrigin(requireString(connectionId, "connectionId")),
  );
  handleTrusted(IPC_CHANNELS.connectionsDirectFromOrigin, (originId: unknown, key: unknown) =>
    service.directConnectionFromOrigin(
      requireString(originId, "originId"),
      requireString(key, "key"),
    ),
  );
  handleTrusted(IPC_CHANNELS.connectionsDiscoverOrigins, () => service.discoverConnectionOrigins());
  // A key typed in the secure field reaches main only here and goes to the vault on save.
  handleTrusted(IPC_CHANNELS.connectionsDirectStart, (target: unknown) =>
    service.startDirectConnection(requireString(target, "target")),
  );
  // Only catalog ids and a non-secret answer (an https address, a folder) cross from the renderer.
  handleTrusted(
    IPC_CHANNELS.connectionsDirectStartCatalog,
    (entryId: unknown, serverId: unknown, answer: unknown) => {
      const parsed = parseCatalogStart(entryId, serverId, answer);
      return service.startCatalogConnection(parsed.entryId, parsed.serverId, parsed.answer);
    },
  );
  handleTrusted(IPC_CHANNELS.connectionsDirectSubmitSecret, (flowId: unknown, input: unknown) =>
    service.submitDirectSecret(requireString(flowId, "flowId"), parseDirectSecretInput(input)),
  );
  handleTrusted(IPC_CHANNELS.connectionsDirectLogin, (flowId: unknown) =>
    service.loginDirectConnection(requireString(flowId, "flowId")),
  );
  handleTrusted(IPC_CHANNELS.connectionsDirectConfigure, (flowId: unknown, input: unknown) =>
    service.configureDirectConnection(
      requireString(flowId, "flowId"),
      parseDirectConfigureInput(input),
    ),
  );
  handleTrusted(IPC_CHANNELS.connectionsDirectConfirm, (flowId: unknown, acceptRisk: unknown) =>
    service.confirmDirectConnection(requireString(flowId, "flowId"), acceptRisk === true),
  );
  handleTrusted(IPC_CHANNELS.connectionsDirectCancel, (flowId: unknown) =>
    service.cancelDirectConnection(requireString(flowId, "flowId")),
  );
  handleTrusted(IPC_CHANNELS.connectionsReconnect, (connectionId: unknown) =>
    service.reconnectConnection(requireString(connectionId, "connectionId")),
  );
  handleTrusted(IPC_CHANNELS.connectionsDirectEdit, (connectionId: unknown) =>
    service.editDirectConnection(requireString(connectionId, "connectionId")),
  );
  handleTrusted(IPC_CHANNELS.connectionsRemove, (connectionId: unknown) =>
    service.removeConnection(requireString(connectionId, "connectionId")),
  );

  handleTrusted(IPC_CHANNELS.browserOpen, (input: unknown) => {
    const parsed = parseBrowserOpen(input);
    return browser.open(parsed.url, parsed.ownerThreadId ?? null, parsed.ownerBotId ?? null);
  });
  handleTrusted(IPC_CHANNELS.browserActivate, (tabId: unknown) =>
    browser.activate(requireString(tabId, "tabId")),
  );
  handleTrusted(IPC_CHANNELS.browserClose, (tabId: unknown) =>
    browser.close(requireString(tabId, "tabId")),
  );
  handleTrusted(IPC_CHANNELS.browserListTabs, () => browser.listTabs());
  handleTrusted(IPC_CHANNELS.browserGetControlState, () => browser.getControlState());
  handleTrusted(IPC_CHANNELS.browserSetVisible, async (input: unknown) => {
    const parsed = parseVisibility(input);
    await browser.setVisible(parsed);
  });
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: "#0b0d0e",
    title: APP_NAME,
    ...(process.platform !== "darwin" && existsSync(applicationIcon)
      ? { icon: applicationIcon }
      : {}),
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hidden" as const, trafficLightPosition: { x: 13, y: 14 } }
      : {}),
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });

  window.once("ready-to-show", () => window.show());
  window.on("close", (event) => {
    if (process.platform === "darwin" && !isQuitting) {
      event.preventDefault();
      window.hide();
    }
  });
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });

  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, targetUrl) => {
    if (!isTrustedRendererUrl(targetUrl)) event.preventDefault();
  });

  return window;
}

function loadRenderer(window: BrowserWindow): Promise<void> {
  const developmentUrl = process.env.ELECTRON_RENDERER_URL;
  return developmentUrl
    ? window.loadURL(developmentUrl)
    : window.loadURL("openbot-app://app/index.html");
}

function configureApplicationMenu(service: AgentService, updater: UpdateService): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        role: "appMenu",
        submenu: [
          {
            label: "Stop all agents",
            accelerator: "CommandOrControl+.",
            click: () => void service.interruptAll(),
          },
          { type: "separator" },
          {
            label: "Check for Updates…",
            click: () => void checkForUpdatesFromMenu(updater),
          },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
    ]),
  );
}

async function openUpdateDownload(updater: UpdateService): Promise<void> {
  const url = updater.getStatus().downloadUrl;
  if (!isReleasePageUrl(url)) throw new Error("No Bastion release page to open.");
  await shell.openExternal(url);
}

/** The app menu has no other feedback: answer the check with a short dialog. */
async function checkForUpdatesFromMenu(updater: UpdateService): Promise<void> {
  const status = await updater.checkForUpdates();
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  const show = (options: Electron.MessageBoxOptions) =>
    parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
  const version = status.availableVersion;
  if (status.phase === "available" && status.mode === "notify" && version) {
    const { response } = await show({
      type: "info",
      message: `${APP_NAME} ${version} is available`,
      detail: `You have ${APP_NAME} ${status.currentVersion}. Download the new version from its release page and install it over this one. Your data stays where it is.`,
      buttons: ["Download", "Later"],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response === 0) await openUpdateDownload(updater).catch(() => undefined);
    return;
  }
  if (status.phase === "downloading" && version) {
    await show({ type: "info", message: `Downloading ${APP_NAME} ${version}…`, buttons: ["OK"] });
  } else if (status.phase === "ready" && version) {
    const { response } = await show({
      type: "info",
      message: `Restart to update to ${APP_NAME} ${version}`,
      detail: "The update also installs the next time you quit.",
      buttons: ["Restart to update", "Later"],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response === 0) await updater.installUpdate().catch(() => undefined);
  } else if (status.phase === "up-to-date") {
    await show({
      type: "info",
      message: `${APP_NAME} ${status.currentVersion} is up to date`,
      buttons: ["OK"],
    });
  } else if (status.phase === "error") {
    await show({ type: "warning", message: status.message ?? "", buttons: ["OK"] });
  } else if (status.phase === "unsupported") {
    await show({ type: "info", message: status.message ?? "", buttons: ["OK"] });
  }
}

/** The person picks files; none when they cancel. */
async function chooseFiles(): Promise<string[]> {
  const options: OpenDialogOptions = { properties: ["openFile", "multiSelections"] };
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, options)
    : await dialog.showOpenDialog(options);
  return result.canceled ? [] : result.filePaths;
}

function forwardAgentEvent(event: AgentEvent): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(IPC_CHANNELS.agentEvent, event);
  if (mainWindow.isFocused() || !Notification.isSupported()) return;

  const content = notificationForAgentEvent(event, agentService?.listBots() ?? []);
  if (!content) return;
  const notification = new Notification(content);
  notification.on("click", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  notification.show();
}

function forwardUpdateStatus(status: import("../shared/ipc").UpdateStatus): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(IPC_CHANNELS.updateEvent, status);
}

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  void app
    .whenReady()
    .then(async () => {
      const userData = app.getPath("userData");
      // A restore confirmed before the relaunch swaps the profile first: nothing has opened it yet.
      const restore = await applyPendingRestore({
        userDataDir: userData,
        workspaceRoot: workspaceRootFor(homedir()),
        appVersion: app.getVersion(),
      });
      // Before any store opens: a profile written by a newer Bastion is never opened or reset.
      const profile = await inspectProfile(userData);
      if (profile.newerStores.length > 0) {
        await refuseNewerProfile(userData, profile);
        return;
      }
      await snapshotBeforeUpgrade({
        userDataDir: userData,
        currentVersion: app.getVersion(),
        inspection: profile,
      })
        .then((result) => {
          if (result.created) console.info(`Saved a copy of the profile in ${result.path}.`);
        })
        .catch((error) => console.error("Unable to save a profile copy before the update:", error));
      // The macOS Dock icon comes from the app bundle: the packaged app and the dev Electron.app
      // (branded by scripts/prepare-bastion-brand.ts) both carry the verified Bastion icns.
      configureContentSecurityPolicy();
      mainWindow = createWindow();
      const store = new BotStore(app.getPath("userData"), homedir());
      await store.initialize();
      mailboxStore = new MailboxStore(app.getPath("userData"), store.sharedRoot);
      await mailboxStore.initialize();
      configureApplicationProtocol();
      configureAttachmentProtocol(mailboxStore);
      browserHost = new BrowserHost(
        mainWindow,
        store.downloadsRoot,
        join(app.getPath("userData"), BROWSER_STATE_FILE),
      );
      await browserHost.restore();
      const setupFile = join(app.getPath("userData"), SETUP_FILE);
      const setupState = await readSetupState(setupFile);
      // Mail server and secret-storage overrides exist for local fakes (end-to-end runs) only:
      // an installed build always talks to Gmail over TLS and needs the OS keychain.
      const allowOverrides = !app.isPackaged;
      const allowBasicSecret = allowOverrides && process.env.OPENBOT_ALLOW_BASIC_SECRET === "1";
      // Without a keyring Linux reports no encryption at all unless plain-text mode is opted into;
      // only end-to-end runs do that, and the vault then reports "basic".
      if (allowBasicSecret && process.platform === "linux")
        safeStorage.setUsePlainTextEncryption(true);
      // One vault for every secret main keeps: the app password and direct connections' access.
      const secretVault = safeStorageVault(safeStorage, process.platform);
      agentService = new AgentService(
        store,
        mailboxStore,
        browserHost,
        readComputerUsePrerequisites,
        30_000,
        setupState.preferredProvider ?? "codex",
        // Electron's network stack honours system and corporate proxy settings.
        {
          copilotFetch: (url, init) => net.fetch(url, init),
          directConnections: {
            vault: secretVault,
            allowBasicSecret,
            openExternal: (url) => shell.openExternal(url),
            // net.fetch fails a redirect: "manual" request instead of returning the 3xx; the
            // adapter reads it through net.request so same-origin redirects can be followed.
            fetch: manualRedirectFetch({
              request: (options) => net.request(options) as unknown as ManualRequestLike,
              fetch: (url, init) => net.fetch(String(url), init),
            }),
            version: app.getVersion(),
          },
        },
      );
      const service = agentService;
      const mailbox = mailboxStore;
      // Notes and files of each agent: attached before initialize() so threads receive them.
      const contextStore = new AgentContextStore(
        app.getPath("userData"),
        // Next to this file in the build: see electron.vite.config.ts.
        pdfTextReader(new URL("./agent-context-pdf-worker.js", import.meta.url)),
      );
      await contextStore
        .load()
        .catch((error) => console.error("Unable to read agent notes and files:", error));
      const agentContext = new AgentContextService(contextStore, {
        conversations: () => service.listBots(),
      });
      agentContext.onChanged((ownerId) =>
        forwardAgentEvent({ type: "agent-context-changed", ownerId }),
      );
      service.attachContext(agentContext);
      void agentContext.readMissingTexts();
      const routineStore = new RoutineStore(app.getPath("userData"));
      await routineStore.load();
      // Agents and standalone threads own routines; only agents run workflow steps.
      const hasConversation = (botId: string) => service.hasConversation(botId);
      // Created below, once the publication service exists; nothing is delivered before start().
      let routineEmail: RoutineEmailBridge | null = null;
      let workflowObserver: WorkflowObserver | null = null;
      routineService = new RoutineService(routineStore, {
        botExists: hasConversation,
        enqueue: (input) => service.enqueueRoutineMessage(input),
        findDelivered: (key) => mailbox.findByIdempotencyKey(key),
        // The routine's own e-mail and the workflows that observe it: neither waits for, nor
        // is stopped by, the other.
        onDelivered: fanOut("Routine delivery", [
          (occurrence) => routineEmail?.handleDelivered(occurrence),
          (occurrence) => workflowObserver?.handleDelivered(occurrence),
        ]),
      });
      const routines = routineService;
      routines.onChanged((board) => forwardAgentEvent({ type: "routines-changed", board }));
      // Missed runs show at once; nothing runs until start(), after the agents settle.
      await routines
        .prepare()
        .catch((error) => console.error("Unable to read missed routine runs:", error));
      // Delegated research: attached before initialize() so threads receive openbot.research.
      const researchRoot = join(app.getPath("userData"), "research");
      const researchStore = new ResearchStore(app.getPath("userData"));
      await researchStore.load();
      researchService = new ResearchService(researchStore, {
        ...service.researchPorts(),
        ...createResearchReader({ researchRoot }),
      });
      const research = researchService;
      researchConversations = new ResearchConversations(
        new ResearchConversationStore(app.getPath("userData")),
        research,
      );
      const conversations = researchConversations;
      service.attachResearch(research, conversations);
      research.onChanged((board) => forwardAgentEvent({ type: "research-changed", board }));
      conversations.onEvent(forwardAgentEvent);
      const publicationStore = new PublicationStore(app.getPath("userData"));
      await publicationStore.load();
      const mailEndpoints = gmailEndpoints(process.env, allowOverrides);
      // The app password stays in main: encrypted by the OS keychain at rest, never sent over IPC.
      publicationService = new PublicationService(publicationStore, {
        vault: secretVault,
        smtp: new GmailSmtp(mailEndpoints.smtp),
        sentMailbox: (account, secret) => new ImapSentMailbox(mailEndpoints.imap, account, secret),
        replies: conversationReplies(service),
        allowBasicSecret,
      });
      const publication = publicationService;
      publication.onChanged((board) => forwardAgentEvent({ type: "email-changed", board }));
      // A routine with emailResult sends the agent's final reply for that trigger, once.
      const bridge = new RoutineEmailBridge({
        publication,
        routines,
        mailbox,
        agents: {
          botExists: hasConversation,
          turnReply: (botId, turnId) => service.turnReply(botId, turnId),
        },
      });
      routineEmail = bridge;
      routines.onChanged(() => bridge.ownersChanged());
      // Workflows continue after a routine replies. They only observe the routine: its turn
      // result goes to its own e-mail first, then to the workflows.
      const workflowStore = new WorkflowStore(app.getPath("userData"));
      await workflowStore.load();
      // Each step runs in a session of its agent, kept apart from the agent's conversation.
      workflowSessions = new WorkflowStepConversations(
        new ResearchConversationStore(app.getPath("userData"), {
          root: join(app.getPath("userData"), "workflows", "sessions"),
        }),
        { session: (sessionId) => workflowService?.session(sessionId) ?? null },
      );
      const stepSessions = workflowSessions;
      stepSessions.onEvent(forwardAgentEvent);
      workflowService = new WorkflowService(workflowStore, {
        routineExists: (routineId) =>
          routineStore.state.routines.some((routine) => routine.id === routineId),
        routineOf: (routineId) =>
          routineStore.state.routines.find((routine) => routine.id === routineId) ?? null,
        // Only the person's "Run again" on a round fires a routine from a workflow.
        routines: {
          board: () => routines.board(),
          fire: (routineId, requestId) => routines.fire(routineId, requestId),
        },
        botExists: (botId) => service.isAgent(botId),
        steps: service.attachWorkflowSteps(stepSessions),
        research: { board: () => research.board(), cancel: (runId) => research.cancel(runId) },
        forgetSessions: (sessionIds) => stepSessions.forget(sessionIds),
      });
      const workflows = workflowService;
      workflows.onChanged((board) => forwardAgentEvent({ type: "workflows-changed", board }));
      const observer = new WorkflowObserver({
        workflows,
        routines,
        mailbox,
        agents: {
          botExists: hasConversation,
          turnReply: (botId, turnId) => service.turnReply(botId, turnId),
        },
        research,
      });
      workflowObserver = observer;
      // A version with "Send the result by email" sends each run's result, once per run.
      const workflowEmail = new WorkflowEmailBridge({ publication, workflows });
      workflows.onRunCompleted((run) => workflowEmail.handleRunCompleted(run));
      service.setTurnResultListener(
        fanOut("Turn result", [
          (result) => bridge.handleTurnResult(result),
          (result) => observer.handleTurnResult(result),
        ]),
      );
      // Nothing is started or reviewed until the agents loaded: with a failed load the agent
      // list is empty, and every workflow and waiting run would look like its agent was deleted.
      const workflowStart = new WorkflowStartGate({
        // Review what was deleted while the app was closed, run the steps left queued, then
        // catch up on what the routines did meanwhile.
        start: () => workflows.start().then(() => observer.sweep()),
        ownersChanged: () => workflows.ownersChanged().then(() => observer.ownersChanged()),
      });
      const workflowOwnersChanged = () => workflowStart.ownersChanged();
      // Before that the sweep on start covers what the research did.
      research.onChanged((board) => {
        if (!workflowStart.started) return;
        void observer.researchChanged(board);
        void workflows
          .researchChanged()
          .catch((error) => console.error("Workflow step research update failed:", error));
      });
      // Group chat: its own store and owner, never a bot. Inviting and previewing only read.
      const groupStore = new GroupStore(app.getPath("userData"));
      await groupStore
        .load()
        .then(() => {
          if (groupStore.quarantinedPath) {
            console.error(`Groups file was unreadable; moved to ${groupStore.quarantinedPath}.`);
          }
        })
        .catch((error) => console.error("Unable to read groups:", error));
      // Each voice is its own ephemeral, read-only thread; the agents' conversations get nothing.
      // A voice may only propose actions (bastion_group.request_action); each runs in Bastion,
      // and only once the person confirms its card in the window.
      let groupsRef: GroupService | null = null;
      const groups = new GroupService(groupStore, createGroupAgentPorts(service, mailbox), {
        voices: service.attachGroupVoices({
          descriptor: GROUP_DYNAMIC_TOOLS,
          handle: (callId, params) =>
            groupsRef
              ? groupsRef.handleGroupTool(callId, params)
              : Promise.resolve({
                  success: false,
                  contentItems: [{ type: "inputText", text: "Groups are starting." }],
                }),
        }),
        actions: createGroupActionPort({
          publication,
          connections: service.confirmedConnections(),
          workflows,
          routines,
        }),
      });
      groupsRef = groups;
      groupService = groups;
      // Running actions cut by a restart are reconciled; proposals stay proposed, never run alone.
      void groups
        .syncActions({ restarted: true })
        .catch((error) => console.error("Unable to reconcile group actions:", error));
      publication.onChanged(() => {
        void groups
          .syncActions()
          .catch((error) => console.error("Unable to follow group email sends:", error));
      });
      const groupActionClock = setInterval(() => {
        void groups
          .expireActions()
          .catch((error) => console.error("Unable to expire group actions:", error));
      }, 60_000);
      groupActionClock.unref?.();
      void groups.expireActions().catch(() => undefined);
      groups.onChanged((change) => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        mainWindow.webContents.send(IPC_CHANNELS.groupsChanged, change);
      });
      routines.onChanged(workflowOwnersChanged);
      const { autoUpdater } = electronUpdater;
      appOrigin = await readAppOrigin({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
      });
      const updateMode = updateModeFor(process.platform);
      updateService = new UpdateService(autoUpdater, {
        currentVersion: app.getVersion(),
        enabled:
          app.isPackaged &&
          updateMode !== null &&
          existsSync(join(process.resourcesPath, "app-update.yml")),
        // macOS is ad-hoc signed and cannot replace itself: it only links to the release page.
        mode: updateMode ?? "notify",
        beforeInstall: prepareForShutdown,
        downloadUrl: releasePageUrl,
      });
      service.on("event", forwardAgentEvent);
      service.on("event", (event) => {
        if (event.type !== "bots-changed") return;
        bridge.ownersChanged();
        void workflowOwnersChanged();
        routines.handleBotsChanged(event.bots).catch((error) => {
          console.error("Unable to apply agent changes to routines:", error);
        });
      });
      updateService.on("status", forwardUpdateStatus);
      updateService.start();
      const agentInitialization = new AgentInitializationGate(() =>
        service.initialize().then(() => {
          // Also after a retry that follows a failed start.
          if (!shutdownStarted) void workflowStart.agentsLoaded();
        }),
      );
      registerIpcHandlers(service, mailboxStore, browserHost, updateService, setupFile, () =>
        agentInitialization.start(),
      );
      registerRoutineHandlers(routines);
      registerResearchHandlers({
        handle: handleTrusted,
        service: research,
        conversation: (runId) => conversations.read(runId),
        researchRoot,
        openPath: (path) => shell.openPath(path),
        openExternal: (url) => shell.openExternal(url),
      });
      registerWorkflowHandlers({
        handle: handleTrusted,
        service: workflows,
        session: (sessionId) => stepSessions.read(sessionId),
      });
      registerEmailHandlers(publication);
      registerAgentContextHandlers({
        handle: handleTrusted,
        service: agentContext,
        chooseFiles,
        openPath: (path) => shell.openPath(path),
      });
      registerGroupHandlers({ handle: handleTrusted, service: groups });
      configureApplicationMenu(service, updateService);
      // Every store opened: record which build last wrote this profile.
      await writeProfileManifest(userData, app.getVersion()).catch((error) =>
        console.error("Unable to record the profile version:", error),
      );
      await loadRenderer(mainWindow);
      reportRestoreOutcome(restore);
      void agentInitialization
        .start()
        .catch((error) => {
          console.error("Unable to initialize the local agent backend:", error);
        })
        // Routines start once the agents settled: deliveries queue even without a provider.
        .finally(() => {
          if (shutdownStarted) return;
          // Workflows start from the agent initialization itself, and only when it succeeded.
          routines.start().catch((error) => console.error("Unable to start routines:", error));
          research
            .start()
            .catch((error) => console.error("Unable to resume research deliveries:", error));
          publication
            .start()
            .then(() => bridge.sweep())
            // Results saved just before the app closed still get their e-mail, once.
            .then(() => workflowEmail.sweep())
            .catch((error) => console.error("Unable to start email sends:", error));
        });

      app.on("activate", () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
          return;
        }
        mainWindow = createWindow();
        void loadRenderer(mainWindow);
      });
    })
    .catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`${APP_NAME} failed to start:`, error);
      dialog.showErrorBox(
        `${APP_NAME} couldn’t start`,
        `${message}\n\nYour local data was not reset or overwritten. See the troubleshooting guide for recovery steps.`,
      );
      app.quit();
    });
}

/** Tells the person how the restore requested before this launch went. */
function reportRestoreOutcome(outcome: RestoreOutcome): void {
  if (outcome.kind === "none") return;
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  const options: Electron.MessageBoxOptions =
    outcome.kind === "restored"
      ? {
          type: "info",
          message: "Backup restored",
          detail: `Restored the backup from ${outcome.pending.backupCreatedAt.slice(0, 16).replace("T", " ")}. Your previous data is kept in ${outcome.pending.asideUserDataDir} and ${outcome.pending.asideWorkspaceDir}. Connect Gmail again to send email.`,
          buttons: ["OK"],
        }
      : {
          type: "warning",
          message: "The backup was not restored",
          detail: `${outcome.kind === "rolled-back" ? outcome.error : outcome.reason} Your data was not changed.`,
          buttons: ["OK"],
        };
  if (outcome.kind === "restored") console.info("Restored a backup:", outcome.pending);
  else console.error("A restore did not complete:", outcome);
  void (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
}

async function refuseNewerProfile(userData: string, profile: ProfileInspection): Promise<void> {
  const text = newerProfileMessage({
    currentVersion: app.getVersion(),
    lastWrittenBy: profile.manifest?.lastWrittenBy ?? null,
    newerStores: profile.newerStores,
  });
  console.error(
    `${APP_NAME} refused a profile from a newer version:`,
    profile.newerStores.map((store) => `${store.file} v${store.foundVersion}`).join(", "),
  );
  const { response } = await dialog.showMessageBox({
    type: "warning",
    title: text.title,
    message: text.message,
    detail: text.detail,
    buttons: ["Quit", "Show data folder"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (response === 1) {
    const error = await shell.openPath(userData);
    if (error) console.error("Unable to open the data folder:", error);
  }
  app.quit();
}

function readComputerUsePrerequisites(): {
  screenRecording: boolean;
  accessibility: boolean;
} {
  if (process.platform !== "darwin") {
    return { screenRecording: false, accessibility: false };
  }
  return {
    screenRecording: systemPreferences.getMediaAccessStatus("screen") === "granted",
    accessibility: systemPreferences.isTrustedAccessibilityClient(false),
  };
}

function readMacPermissions(): MacPermissionsState {
  if (process.platform !== "darwin") {
    return { screenRecording: "unknown", accessibility: "unknown" };
  }
  return {
    screenRecording: systemPreferences.getMediaAccessStatus("screen"),
    accessibility: systemPreferences.isTrustedAccessibilityClient(false)
      ? "granted"
      : "not-determined",
  };
}

async function requestMacPermission(permission: MacPermissionId): Promise<MacPermissionsState> {
  if (process.platform !== "darwin") return readMacPermissions();
  if (permission === "accessibility") {
    systemPreferences.isTrustedAccessibilityClient(true);
    return readMacPermissions();
  }

  const state = systemPreferences.getMediaAccessStatus("screen");
  if (state === "not-determined") {
    await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } });
  } else if (state === "denied" || state === "unknown") {
    await shell.openExternal(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    );
  }
  return readMacPermissions();
}

function parseProvider(input: unknown): AgentProviderId {
  if (!input || typeof input !== "object") throw new Error("Setup input is required.");
  return parseProviderId(Reflect.get(input, "preferredProvider"));
}

function parseProviderId(input: unknown): AgentProviderId {
  if (!isAgentProviderId(input)) throw new Error("Unknown provider.");
  return input;
}

function parseMacPermission(input: unknown): MacPermissionId {
  if (input !== "screen-recording" && input !== "accessibility") {
    throw new Error("Unknown macOS permission.");
  }
  return input;
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", (event) => {
  isQuitting = true;
  if (shutdownStarted) return;
  event.preventDefault();
  void prepareForShutdown().finally(() => app.quit());
});

async function prepareForShutdown(): Promise<void> {
  if (shutdownStarted) return;
  shutdownStarted = true;
  isQuitting = true;
  updateService?.stop();
  await (browserHost?.destroy() ?? Promise.resolve());
  await (routineService?.stop() ?? Promise.resolve());
  await (researchService?.stop() ?? Promise.resolve());
  await (researchConversations?.flush() ?? Promise.resolve());
  await (workflowService?.stop() ?? Promise.resolve());
  await (workflowSessions?.flush() ?? Promise.resolve());
  await (publicationService?.stop() ?? Promise.resolve());
  // No group voice publishes after this; a call in flight comes back paused on the next start.
  await (groupService?.stop() ?? Promise.resolve());
  await (agentService?.stop() ?? Promise.resolve());
}

function registerRoutineHandlers(routines: RoutineService): void {
  handleTrusted(IPC_CHANNELS.routinesBoard, () => routines.board());
  handleTrusted(IPC_CHANNELS.routinesSave, (input: unknown) => {
    if (!isObject(input) || !isObject(input.draft)) throw new Error("Invalid routine.");
    const id = input.id === null ? null : requireString(input.id, "id");
    if (typeof input.expectedVersion !== "number" || !Number.isInteger(input.expectedVersion)) {
      throw new Error("Invalid routine version.");
    }
    return routines.save(id, input.expectedVersion, input.draft as unknown as RoutineDraft);
  });
  handleTrusted(IPC_CHANNELS.routinesDelete, (routineId: unknown) =>
    routines.delete(requireString(routineId, "routineId")),
  );
  handleTrusted(IPC_CHANNELS.routinesFire, (routineId: unknown, requestId: unknown) =>
    routines.fire(requireString(routineId, "routineId"), requireString(requestId, "requestId")),
  );
  handleTrusted(IPC_CHANNELS.routinesApprove, (occurrenceId: unknown, sha256: unknown) =>
    routines.approve(requireString(occurrenceId, "occurrenceId"), requireString(sha256, "sha256")),
  );
  handleTrusted(IPC_CHANNELS.routinesReject, (occurrenceId: unknown) =>
    routines.reject(requireString(occurrenceId, "occurrenceId")),
  );
  handleTrusted(IPC_CHANNELS.routinesReconcile, (occurrenceId: unknown) =>
    routines.reconcile(requireString(occurrenceId, "occurrenceId")),
  );
  handleTrusted(
    IPC_CHANNELS.routinesConfigureWebhook,
    (routineId: unknown, publicKeyPem: unknown) => {
      if (publicKeyPem !== null && typeof publicKeyPem !== "string") {
        throw new Error("Invalid public key.");
      }
      return routines.configureWebhook(requireString(routineId, "routineId"), publicKeyPem);
    },
  );
  handleTrusted(IPC_CHANNELS.routinesRunMissed, (routineId: unknown, identity: unknown) =>
    routines.runMissed(requireString(routineId, "routineId"), requireString(identity, "identity")),
  );
  handleTrusted(IPC_CHANNELS.routinesDismissMissed, (routineId: unknown) =>
    routines.dismissMissed(requireString(routineId, "routineId")),
  );
}

function registerEmailHandlers(publication: PublicationService): void {
  handleTrusted(IPC_CHANNELS.emailBoard, () => publication.board());
  handleTrusted(IPC_CHANNELS.emailConnect, (input: unknown) => {
    if (!isObject(input)) throw new Error("Invalid Gmail connection.");
    return publication.connect({
      account: requireString(input.account, "account"),
      appPassword: requireString(input.appPassword, "appPassword"),
    });
  });
  handleTrusted(IPC_CHANNELS.emailDisconnect, () => publication.disconnect());
  handleTrusted(IPC_CHANNELS.emailPreviewConversationSend, (botId: unknown, messageId: unknown) =>
    publication.previewConversationSend(
      requireString(botId, "botId"),
      requireString(messageId, "messageId"),
    ),
  );
  handleTrusted(IPC_CHANNELS.emailSendConversation, (input: unknown) => {
    if (!isObject(input)) throw new Error("Invalid email send.");
    return publication.sendConversation(
      requireString(input.botId, "botId"),
      requireString(input.messageId, "messageId"),
      requireString(input.sha256, "sha256"),
      requireString(input.to, "to"),
    );
  });
  handleTrusted(IPC_CHANNELS.emailConfirm, (sendId: unknown, sha256: unknown, to: unknown) =>
    publication.confirm(
      requireString(sendId, "sendId"),
      requireString(sha256, "sha256"),
      requireString(to, "to"),
    ),
  );
  handleTrusted(IPC_CHANNELS.emailRetry, (sendId: unknown) =>
    publication.retry(requireString(sendId, "sendId")),
  );
  handleTrusted(IPC_CHANNELS.emailReconcile, (sendId: unknown) =>
    publication.reconcile(requireString(sendId, "sendId")),
  );
  handleTrusted(IPC_CHANNELS.emailDeclareNotSent, (sendId: unknown) =>
    publication.declareNotSent(requireString(sendId, "sendId")),
  );
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${field} is required.`);
  return value;
}

function parseSendMessage(value: unknown): SendMessageInput {
  if (!isObject(value)) throw new Error("Invalid send message request.");
  const attachmentDraftIds = value.attachmentDraftIds ?? [];
  if (
    !Array.isArray(attachmentDraftIds) ||
    !attachmentDraftIds.every((item) => typeof item === "string")
  ) {
    throw new Error("Invalid attachment drafts.");
  }
  if (typeof value.text !== "string") throw new Error("text is required.");
  if (!value.text.trim() && attachmentDraftIds.length === 0) {
    throw new Error("A message or attachment is required.");
  }
  const replyToMessageId = value.replyToMessageId ?? null;
  if (replyToMessageId !== null && typeof replyToMessageId !== "string") {
    throw new Error("Invalid reply target.");
  }
  return {
    botId: requireString(value.botId, "botId"),
    text: value.text,
    attachmentDraftIds,
    replyToMessageId: replyToMessageId?.trim() || null,
  };
}

function parseMessageReaction(value: unknown) {
  if (!isObject(value)) throw new Error("Invalid message reaction request.");
  const emoji = value.emoji;
  if (emoji !== null && !isMessageReaction(emoji)) {
    throw new Error("Invalid message reaction.");
  }
  return {
    botId: requireString(value.botId, "botId"),
    messageId: requireString(value.messageId, "messageId"),
    emoji,
  };
}

function parseImportAttachments(value: unknown): ImportAttachmentsInput {
  if (!isObject(value) || !Array.isArray(value.paths) || !Array.isArray(value.data)) {
    throw new Error("Invalid attachment import.");
  }
  if (!value.paths.every((path) => typeof path === "string" && path.length > 0)) {
    throw new Error("Invalid attachment path.");
  }
  const data = value.data.map((item) => {
    if (
      !isObject(item) ||
      typeof item.name !== "string" ||
      typeof item.mimeType !== "string" ||
      !(item.bytes instanceof Uint8Array)
    ) {
      throw new Error("Invalid attachment data.");
    }
    return { name: item.name, mimeType: item.mimeType, bytes: item.bytes };
  });
  return { paths: value.paths, data };
}

function parseOpenAttachment(value: unknown): OpenAttachmentInput {
  if (!isObject(value) || (value.action !== "open" && value.action !== "reveal")) {
    throw new Error("Invalid attachment action.");
  }
  return {
    attachmentId: requireString(value.attachmentId, "attachmentId"),
    action: value.action,
  };
}

function parseCancelQueuedMessage(value: unknown): CancelQueuedMessageInput {
  if (!isObject(value)) throw new Error("Invalid queue cancellation request.");
  return {
    botId: requireString(value.botId, "botId"),
    deliveryId: requireString(value.deliveryId, "deliveryId"),
  };
}

function parseSetQueuePaused(value: unknown): SetQueuePausedInput {
  if (!isObject(value) || typeof value.paused !== "boolean") {
    throw new Error("Invalid queue pause request.");
  }
  return { botId: requireString(value.botId, "botId"), paused: value.paused };
}

function configureAttachmentProtocol(mailbox: MailboxStore): void {
  session.defaultSession.protocol.handle("openbot-attachment", async (request) => {
    try {
      const url = new URL(request.url);
      const id = url.pathname.split("/").filter(Boolean).at(-1);
      const attachment = id ? await mailbox.resolveAttachment(id) : null;
      if (!attachment) return new Response("Not found", { status: 404 });
      return new Response(await readFile(attachment.path), {
        headers: {
          "Content-Type": attachment.mimeType,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Disposition": "inline",
        },
      });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
}

function configureApplicationProtocol(): void {
  const rendererRoot = resolve(__dirname, "../renderer");
  session.defaultSession.protocol.handle("openbot-app", async (request) => {
    try {
      const url = new URL(request.url);
      if (url.host !== "app") return new Response("Not found", { status: 404 });
      const pathname = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
      const filePath = resolve(rendererRoot, `.${pathname}`);
      const candidate = relative(rendererRoot, filePath);
      if (candidate.startsWith("..") || isAbsolute(candidate)) {
        return new Response("Not found", { status: 404 });
      }
      return new Response(await readFile(filePath), {
        headers: {
          "Content-Type": applicationContentType(filePath),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
}

function applicationContentType(path: string): string {
  switch (extname(path).toLowerCase()) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".woff2":
      return "font/woff2";
    default:
      return "application/octet-stream";
  }
}

function parseInterrupt(value: unknown): InterruptTurnInput {
  if (!isObject(value)) throw new Error("Invalid interrupt request.");
  return {
    botId: requireString(value.botId, "botId"),
    turnId: requireString(value.turnId, "turnId"),
  };
}

function parsePromptResponse(value: unknown): RespondToPromptInput {
  if (
    !isObject(value) ||
    (typeof value.requestId !== "string" && typeof value.requestId !== "number")
  ) {
    throw new Error("Invalid prompt response.");
  }
  if (!isObject(value.answers)) throw new Error("Prompt answers are required.");
  const answers: Record<string, string[]> = {};
  for (const [key, answer] of Object.entries(value.answers)) {
    if (!Array.isArray(answer) || !answer.every((item) => typeof item === "string")) {
      throw new Error("Invalid prompt answer.");
    }
    answers[key] = answer;
  }
  return { requestId: value.requestId, answers };
}

function parseBrowserOpen(value: unknown): BrowserOpenInput {
  if (!isObject(value)) throw new Error("Invalid browser open request.");
  return {
    url: requireString(value.url, "url"),
    ownerThreadId:
      value.ownerThreadId === null || value.ownerThreadId === undefined
        ? null
        : requireString(value.ownerThreadId, "ownerThreadId"),
    ownerBotId:
      value.ownerBotId === null || value.ownerBotId === undefined
        ? null
        : requireString(value.ownerBotId, "ownerBotId"),
  };
}

function parseVisibility(value: unknown): BrowserVisibilityInput {
  if (!isObject(value) || typeof value.visible !== "boolean") {
    throw new Error("Invalid browser visibility request.");
  }
  return {
    visible: value.visible,
    bounds: value.bounds === undefined ? undefined : parseBounds(value.bounds),
  };
}

function parseBounds(value: unknown): BrowserBounds {
  if (!isObject(value)) throw new Error("Invalid browser bounds.");
  const fields = ["x", "y", "width", "height"] as const;
  for (const field of fields) {
    if (typeof value[field] !== "number" || !Number.isFinite(value[field])) {
      throw new Error(`Invalid browser bound: ${field}.`);
    }
  }
  return {
    x: value.x as number,
    y: value.y as number,
    width: value.width as number,
    height: value.height as number,
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseOptionalItemIds(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 500 || !value.every((id) => typeof id === "string")) {
    throw new Error("itemIds must be a list of preview item ids.");
  }
  return value as string[];
}

const CONFIGURE_HEADER_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
/** Headers the MCP transport sets itself; never taken from the person. */
const CONFIGURE_RESERVED_HEADERS = new Set([
  "accept",
  "content-type",
  "content-length",
  "host",
  "connection",
  "mcp-session-id",
  "mcp-protocol-version",
  "last-event-id",
  "cookie",
  "transfer-encoding",
]);

/**
 * The connection method a person set in the add dialog. Header values and the client secret come
 * from secure fields; they are never logged or echoed, and the flow validates them again.
 */
function parseDirectConfigureInput(value: unknown): DirectConfigureInput {
  if (!isObject(value)) throw new Error("Invalid connection method.");
  const form = value.form;
  if (form !== "open" && form !== "headers" && form !== "login") {
    throw new Error("Invalid connection method.");
  }
  const text = (field: unknown, label: string, max: number): string | undefined => {
    if (field === undefined || field === null) return undefined;
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused.
    if (typeof field !== "string" || field.length > max || /[\u0000-\u001f\u007f]/.test(field)) {
      throw new Error(`Invalid ${label}.`);
    }
    return field;
  };
  let headers: DirectConfigureInput["headers"];
  if (value.headers !== undefined && value.headers !== null) {
    if (!Array.isArray(value.headers) || value.headers.length > 20) {
      throw new Error("Invalid headers.");
    }
    const seen = new Set<string>();
    headers = value.headers.map((entry: unknown) => {
      if (!isObject(entry)) throw new Error("Invalid headers.");
      const name = text(entry.name, "header name", 64)?.trim() ?? "";
      if (
        !CONFIGURE_HEADER_NAME.test(name) ||
        CONFIGURE_RESERVED_HEADERS.has(name.toLowerCase()) ||
        seen.has(name.toLowerCase())
      ) {
        throw new Error("Invalid header name.");
      }
      seen.add(name.toLowerCase());
      const headerValue = text(entry.value, "header value", 8_192);
      return headerValue === undefined ? { name } : { name, value: headerValue };
    });
  }
  const clientId = text(value.clientId, "client ID", 512);
  const clientSecret = text(value.clientSecret, "client secret", 8_192);
  const authorizationServer = text(value.authorizationServer, "provider address", 2_000);
  const scopes = text(value.scopes, "scopes", 1_000);
  const address = text(value.address, "address", 2_000);
  return {
    form,
    ...(address !== undefined ? { address } : {}),
    ...(headers ? { headers } : {}),
    ...(clientId !== undefined ? { clientId } : {}),
    ...(clientSecret !== undefined ? { clientSecret } : {}),
    ...(authorizationServer !== undefined ? { authorizationServer } : {}),
    ...(scopes !== undefined ? { scopes } : {}),
  };
}

const CATALOG_ID = /^[a-z0-9-]{1,64}$/;

/**
 * A catalog start: entry and server ids, and the answer the server asks for (an https address or
 * a folder). The answer is never a secret: one that looks like a credential is refused.
 */
function parseCatalogStart(
  entryId: unknown,
  serverId: unknown,
  answer: unknown,
): { entryId: string; serverId: string; answer?: string } {
  if (typeof entryId !== "string" || !CATALOG_ID.test(entryId)) {
    throw new Error("Invalid catalog entry.");
  }
  if (typeof serverId !== "string" || !CATALOG_ID.test(serverId)) {
    throw new Error("Invalid catalog server.");
  }
  if (answer === undefined || answer === null || answer === "") return { entryId, serverId };
  if (
    typeof answer !== "string" ||
    answer.length > 1_000 ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused.
    /[\u0000-\u001f\u007f]/.test(answer)
  ) {
    throw new Error("Invalid answer.");
  }
  if (redactText(answer) !== answer) throw new Error(CATALOG_ANSWER_REFUSED);
  return { entryId, serverId, answer };
}

/** The secure field's input for a direct connection; values are never logged or echoed. */
function parseDirectSecretInput(value: unknown): DirectSecretInput {
  if (!isObject(value)) throw new Error("Invalid key input.");
  const text = (field: unknown, label: string, max: number) => {
    if (field === undefined || field === null) return undefined;
    if (typeof field !== "string" || field.length > max) throw new Error(`Invalid ${label}.`);
    return field;
  };
  let env: Record<string, string> | undefined;
  if (value.env !== undefined && value.env !== null) {
    if (!isObject(value.env)) throw new Error("Invalid environment values.");
    const entries = Object.entries(value.env);
    if (entries.length > 50 || !entries.every(([, item]) => typeof item === "string")) {
      throw new Error("Invalid environment values.");
    }
    env = Object.fromEntries(entries) as Record<string, string>;
  }
  return {
    value: text(value.value, "key", 16_384),
    header: text(value.header, "header", 200),
    ...(env ? { env } : {}),
  };
}
