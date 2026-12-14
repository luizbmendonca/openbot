import { contextBridge, ipcRenderer, webUtils } from "electron";
import {
  type AgentEvent,
  type AttachmentImportEvent,
  type ImportAttachmentsInput,
  IPC_CHANNELS,
  type OpenBotDesktopApi,
  type UpdateStatus,
} from "../shared/ipc";

const attachmentImportListeners = new Set<(event: AttachmentImportEvent) => void>();

function emitAttachmentImport(event: AttachmentImportEvent): void {
  for (const listener of attachmentImportListeners) listener(event);
}

async function importFiles(files: File[]): Promise<void> {
  if (files.length === 0) return;
  const requestId = crypto.randomUUID();
  emitAttachmentImport({ type: "started", requestId });
  try {
    const input: ImportAttachmentsInput = { paths: [], data: [] };
    for (const file of files) {
      const path = webUtils.getPathForFile(file);
      if (path) input.paths.push(path);
      else {
        input.data.push({
          name: file.name || `pasted-${Date.now()}.png`,
          mimeType: file.type,
          bytes: new Uint8Array(await file.arrayBuffer()),
        });
      }
    }
    const attachments = await ipcRenderer.invoke(IPC_CHANNELS.agentImportAttachments, input);
    emitAttachmentImport({ type: "completed", requestId, attachments });
  } catch (error) {
    emitAttachmentImport({
      type: "error",
      requestId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

window.addEventListener("dragover", (event) => {
  if ([...(event.dataTransfer?.items ?? [])].some((item) => item.kind === "file")) {
    event.preventDefault();
  }
});
window.addEventListener("drop", (event) => {
  const files = [...(event.dataTransfer?.files ?? [])];
  if (!files.length) return;
  event.preventDefault();
  void importFiles(files);
});
window.addEventListener("paste", (event) => {
  const files = [...(event.clipboardData?.files ?? [])];
  if (files.length) {
    event.preventDefault();
    void importFiles(files);
  }
});

const openbotApi: OpenBotDesktopApi = {
  routines: {
    advanceBrowser: (owner, id) => ipcRenderer.invoke("routine:browser", owner, id),
    revokeFile: (owner, id) => ipcRenderer.invoke("routine:revoke-file", owner, id),
    recordReceipt: (owner, id, receipt) =>
      ipcRenderer.invoke("routine:record-receipt", owner, id, receipt),
    list: (owner) => ipcRenderer.invoke("routine:list", owner),
    save: (owner, id, version, draft) =>
      ipcRenderer.invoke("routine:save", owner, id, version, draft),
    chooseFile: (owner) => ipcRenderer.invoke("routine:file", owner),
    trigger: (owner, id, request) => ipcRenderer.invoke("routine:trigger", owner, id, request),
    webhook: (owner, id, key) => ipcRenderer.invoke("routine:webhook", owner, id, key),
    approve: (owner, id, hash, options) =>
      ipcRenderer.invoke("routine:approve", owner, id, hash, options),
    revokeApproval: (owner, id) => ipcRenderer.invoke("routine:revoke-approval", owner, id),
    publish: (owner, id) => ipcRenderer.invoke("routine:publish", owner, id),
    reconcile: (owner, id) => ipcRenderer.invoke("routine:reconcile", owner, id),
    revise: (owner, id) => ipcRenderer.invoke("routine:revise", owner, id),
  },
  operatorTools: {
    connections: () => ipcRenderer.invoke("operator:connections"),
    connect: (c) => ipcRenderer.invoke("operator:connect", c),
    disconnect: (id) => ipcRenderer.invoke("operator:disconnect", id),
    skills: (bot) => ipcRenderer.invoke("operator:skills", bot),
    install: (bot, name, body) => ipcRenderer.invoke("operator:install-skill", bot, name, body),
    activate: (bot, id) => ipcRenderer.invoke("operator:activate-skill", bot, id),
  },
  research: {
    list: (id) => ipcRenderer.invoke("research:list", id),
    start: (input) => ipcRenderer.invoke("research:start", input),
    cancel: (bot, id) => ipcRenderer.invoke("research:cancel", bot, id),
    revoke: (bot, id) => ipcRenderer.invoke("research:revoke", bot, id),
    revokePage: (bot, id, url) => ipcRenderer.invoke("research:revoke-page", bot, id, url),
    getCaller: (bot) => ipcRenderer.invoke("research:caller", bot),
    setCaller: (bot, caller) => ipcRenderer.invoke("research:set-caller", bot, caller),
  },
  getAppInfo: () => ipcRenderer.invoke(IPC_CHANNELS.getAppInfo),
  getSetupState: () => ipcRenderer.invoke(IPC_CHANNELS.getSetupState),
  saveSetup: (input) => ipcRenderer.invoke(IPC_CHANNELS.saveSetup, input),
  getMacPermissions: () => ipcRenderer.invoke(IPC_CHANNELS.getMacPermissions),
  requestMacPermission: (permission) =>
    ipcRenderer.invoke(IPC_CHANNELS.requestMacPermission, permission),
  openExternal: (destination) => ipcRenderer.invoke(IPC_CHANNELS.openExternal, destination),
  openUrl: (url) => ipcRenderer.invoke(IPC_CHANNELS.openUrl, url),
  agent: {
    listProviders: () => ipcRenderer.invoke(IPC_CHANNELS.providerList),
    configureProvider: (input) => ipcRenderer.invoke(IPC_CHANNELS.providerConfigure, input),
    disconnectProvider: (provider) => ipcRenderer.invoke(IPC_CHANNELS.providerDisconnect, provider),
    chooseProviderFile: (botId) => ipcRenderer.invoke(IPC_CHANNELS.providerChooseFile, botId),
    revokeProviderFile: (botId) => ipcRenderer.invoke(IPC_CHANNELS.providerRevokeFile, botId),
    getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.agentGetStatus),
    getUsage: () => ipcRenderer.invoke(IPC_CHANNELS.agentGetUsage),
    listModels: () => ipcRenderer.invoke(IPC_CHANNELS.agentListModels),
    listBots: () => ipcRenderer.invoke(IPC_CHANNELS.agentListBots),
    createBot: () => ipcRenderer.invoke(IPC_CHANNELS.agentCreateBot),
    updateBot: (input) => ipcRenderer.invoke(IPC_CHANNELS.agentUpdateBot, input),
    deleteBot: (botId) => ipcRenderer.invoke(IPC_CHANNELS.agentDeleteBot, botId),
    readMemoryStrategy: (botId) => ipcRenderer.invoke(IPC_CHANNELS.agentReadMemoryStrategy, botId),
    setMemoryStrategy: (botId, id) =>
      ipcRenderer.invoke(IPC_CHANNELS.agentSetMemoryStrategy, botId, id),
    readTaskMemory: (botId) => ipcRenderer.invoke(IPC_CHANNELS.agentReadTaskMemory, botId),
    changeTaskMemory: (botId, change) =>
      ipcRenderer.invoke(IPC_CHANNELS.agentChangeTaskMemory, botId, change),
    readConversation: (botId) => ipcRenderer.invoke(IPC_CHANNELS.agentReadConversation, botId),
    chooseAttachments: () => ipcRenderer.invoke(IPC_CHANNELS.agentChooseAttachments),
    onAttachmentImport: (listener) => {
      attachmentImportListeners.add(listener);
      return () => attachmentImportListeners.delete(listener);
    },
    discardDraftAttachment: (attachmentId) =>
      ipcRenderer.invoke(IPC_CHANNELS.agentDiscardDraftAttachment, attachmentId),
    openAttachment: (input) => ipcRenderer.invoke(IPC_CHANNELS.agentOpenAttachment, input),
    sendMessage: (input) => ipcRenderer.invoke(IPC_CHANNELS.agentSendMessage, input),
    setMessageReaction: (input) => ipcRenderer.invoke(IPC_CHANNELS.agentSetMessageReaction, input),
    listQueue: (botId) => ipcRenderer.invoke(IPC_CHANNELS.agentListQueue, botId),
    cancelQueuedMessage: (input) =>
      ipcRenderer.invoke(IPC_CHANNELS.agentCancelQueuedMessage, input),
    setQueuePaused: (input) => ipcRenderer.invoke(IPC_CHANNELS.agentSetQueuePaused, input),
    interrupt: (input) => ipcRenderer.invoke(IPC_CHANNELS.agentInterrupt, input),
    respondToPrompt: (input) => ipcRenderer.invoke(IPC_CHANNELS.agentRespondToPrompt, input),
    onEvent: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: AgentEvent) => listener(payload);
      ipcRenderer.on(IPC_CHANNELS.agentEvent, handler);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.agentEvent, handler);
    },
  },
  browser: {
    open: (input) => ipcRenderer.invoke(IPC_CHANNELS.browserOpen, input),
    activate: (tabId) => ipcRenderer.invoke(IPC_CHANNELS.browserActivate, tabId),
    close: (tabId) => ipcRenderer.invoke(IPC_CHANNELS.browserClose, tabId),
    listTabs: () => ipcRenderer.invoke(IPC_CHANNELS.browserListTabs),
    setOperatorControl: (hold) => ipcRenderer.invoke(IPC_CHANNELS.browserSetOperatorControl, hold),
    getControlState: () => ipcRenderer.invoke(IPC_CHANNELS.browserGetControlState),
    setVisible: (input) => ipcRenderer.invoke(IPC_CHANNELS.browserSetVisible, input),
  },
  update: {
    getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.updateGetStatus),
    check: () => ipcRenderer.invoke(IPC_CHANNELS.updateCheck),
    download: () => ipcRenderer.invoke(IPC_CHANNELS.updateDownload),
    install: () => ipcRenderer.invoke(IPC_CHANNELS.updateInstall),
    onEvent: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, status: UpdateStatus) => listener(status);
      ipcRenderer.on(IPC_CHANNELS.updateEvent, handler);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.updateEvent, handler);
    },
  },
  maintenance: {
    exportData: () => ipcRenderer.invoke(IPC_CHANNELS.maintenanceExportData),
    exportDiagnostics: () => ipcRenderer.invoke(IPC_CHANNELS.maintenanceExportDiagnostics),
  },
};

contextBridge.exposeInMainWorld("openbot", openbotApi);
