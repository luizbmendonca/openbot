import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { GroupsChange } from "../shared/groups";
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
  getAppInfo: () => ipcRenderer.invoke(IPC_CHANNELS.getAppInfo),
  getSetupState: () => ipcRenderer.invoke(IPC_CHANNELS.getSetupState),
  saveSetup: (input) => ipcRenderer.invoke(IPC_CHANNELS.saveSetup, input),
  getMacPermissions: () => ipcRenderer.invoke(IPC_CHANNELS.getMacPermissions),
  requestMacPermission: (permission) =>
    ipcRenderer.invoke(IPC_CHANNELS.requestMacPermission, permission),
  openExternal: (destination) => ipcRenderer.invoke(IPC_CHANNELS.openExternal, destination),
  openUrl: (url) => ipcRenderer.invoke(IPC_CHANNELS.openUrl, url),
  agent: {
    getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.agentGetStatus),
    getUsage: () => ipcRenderer.invoke(IPC_CHANNELS.agentGetUsage),
    listModels: () => ipcRenderer.invoke(IPC_CHANNELS.agentListModels),
    listBots: () => ipcRenderer.invoke(IPC_CHANNELS.agentListBots),
    createBot: () => ipcRenderer.invoke(IPC_CHANNELS.agentCreateBot),
    updateBot: (input) => ipcRenderer.invoke(IPC_CHANNELS.agentUpdateBot, input),
    deleteBot: (botId) => ipcRenderer.invoke(IPC_CHANNELS.agentDeleteBot, botId),
    createThread: (input) => ipcRenderer.invoke(IPC_CHANNELS.agentCreateThread, input),
    setThreadAgent: (input) => ipcRenderer.invoke(IPC_CHANNELS.agentSetThreadAgent, input),
    convertThread: (input) => ipcRenderer.invoke(IPC_CHANNELS.agentConvertThread, input),
    deleteThread: (botId) => ipcRenderer.invoke(IPC_CHANNELS.agentDeleteThread, botId),
    saveSetupStep: (input) => ipcRenderer.invoke(IPC_CHANNELS.agentSaveSetupStep, input),
    confirmSetup: (input) => ipcRenderer.invoke(IPC_CHANNELS.agentConfirmSetup, input),
    draftSetup: (input) => ipcRenderer.invoke(IPC_CHANNELS.agentDraftSetup, input),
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
    switchToFallback: (botId) => ipcRenderer.invoke(IPC_CHANNELS.agentSwitchToFallback, botId),
    resendAfterFallback: (input) =>
      ipcRenderer.invoke(IPC_CHANNELS.agentResendAfterFallback, input),
    dismissFallbackOffer: (botId) =>
      ipcRenderer.invoke(IPC_CHANNELS.agentDismissFallbackOffer, botId),
    retryProvider: (provider) => ipcRenderer.invoke(IPC_CHANNELS.agentRetryProvider, provider),
    onEvent: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: AgentEvent) => listener(payload);
      ipcRenderer.on(IPC_CHANNELS.agentEvent, handler);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.agentEvent, handler);
    },
  },
  agentContext: {
    get: (conversationId) => ipcRenderer.invoke(IPC_CHANNELS.agentContextGet, conversationId),
    addNote: (ownerId, note) => ipcRenderer.invoke(IPC_CHANNELS.agentContextAddNote, ownerId, note),
    updateNote: (ownerId, noteId, note) =>
      ipcRenderer.invoke(IPC_CHANNELS.agentContextUpdateNote, ownerId, noteId, note),
    chooseFiles: (ownerId) => ipcRenderer.invoke(IPC_CHANNELS.agentContextChooseFiles, ownerId),
    addFiles: (ownerId, files) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.agentContextAddFiles,
        ownerId,
        files.map((file) => ({ name: file.name, path: webUtils.getPathForFile(file) })),
      ),
    describeFile: (ownerId, fileId, description) =>
      ipcRenderer.invoke(IPC_CHANNELS.agentContextDescribeFile, ownerId, fileId, description),
    openFile: (ownerId, fileId) =>
      ipcRenderer.invoke(IPC_CHANNELS.agentContextOpenFile, ownerId, fileId),
    remove: (ownerId, itemId) =>
      ipcRenderer.invoke(IPC_CHANNELS.agentContextRemove, ownerId, itemId),
    acceptSuggestion: (suggestionId, note) =>
      ipcRenderer.invoke(IPC_CHANNELS.agentContextAcceptSuggestion, suggestionId, note),
    dismissSuggestion: (suggestionId) =>
      ipcRenderer.invoke(IPC_CHANNELS.agentContextDismissSuggestion, suggestionId),
  },
  connections: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.connectionsList),
    test: (connectionId) => ipcRenderer.invoke(IPC_CHANNELS.connectionsTest, connectionId),
    startSetup: () => ipcRenderer.invoke(IPC_CHANNELS.connectionsStartSetup),
    sendSetupMessage: (text) => ipcRenderer.invoke(IPC_CHANNELS.connectionsSendSetupMessage, text),
    confirmProposal: (proposalId, itemIds) =>
      ipcRenderer.invoke(IPC_CHANNELS.connectionsConfirmProposal, proposalId, itemIds),
    closeSetup: () => ipcRenderer.invoke(IPC_CHANNELS.connectionsCloseSetup),
    listOrigins: () => ipcRenderer.invoke(IPC_CHANNELS.connectionsListOrigins),
    previewOrigin: (originId, keys) =>
      ipcRenderer.invoke(IPC_CHANNELS.connectionsPreviewOrigin, originId, keys),
    cancelProposal: (proposalId) =>
      ipcRenderer.invoke(IPC_CHANNELS.connectionsCancelProposal, proposalId),
    directFromOrigin: (originId, key) =>
      ipcRenderer.invoke(IPC_CHANNELS.connectionsDirectFromOrigin, originId, key),
    discoverOrigins: () => ipcRenderer.invoke(IPC_CHANNELS.connectionsDiscoverOrigins),
    currentProposal: () => ipcRenderer.invoke(IPC_CHANNELS.connectionsCurrentProposal),
    confirmCommands: (proposalId) =>
      ipcRenderer.invoke(IPC_CHANNELS.connectionsConfirmCommands, proposalId),
    reviewOrigin: (connectionId) =>
      ipcRenderer.invoke(IPC_CHANNELS.connectionsReviewOrigin, connectionId),
    startDirect: (target) => ipcRenderer.invoke(IPC_CHANNELS.connectionsDirectStart, target),
    startDirectCatalog: (entryId, serverId, answer) =>
      ipcRenderer.invoke(IPC_CHANNELS.connectionsDirectStartCatalog, entryId, serverId, answer),
    submitDirectSecret: (flowId, input) =>
      ipcRenderer.invoke(IPC_CHANNELS.connectionsDirectSubmitSecret, flowId, input),
    loginDirect: (flowId) => ipcRenderer.invoke(IPC_CHANNELS.connectionsDirectLogin, flowId),
    configureDirect: (flowId, input) =>
      ipcRenderer.invoke(IPC_CHANNELS.connectionsDirectConfigure, flowId, input),
    confirmDirect: (flowId, acceptRisk) =>
      ipcRenderer.invoke(IPC_CHANNELS.connectionsDirectConfirm, flowId, acceptRisk),
    cancelDirect: (flowId) => ipcRenderer.invoke(IPC_CHANNELS.connectionsDirectCancel, flowId),
    reconnect: (connectionId) =>
      ipcRenderer.invoke(IPC_CHANNELS.connectionsReconnect, connectionId),
    editDirect: (connectionId) =>
      ipcRenderer.invoke(IPC_CHANNELS.connectionsDirectEdit, connectionId),
    remove: (connectionId) => ipcRenderer.invoke(IPC_CHANNELS.connectionsRemove, connectionId),
  },
  browser: {
    open: (input) => ipcRenderer.invoke(IPC_CHANNELS.browserOpen, input),
    activate: (tabId) => ipcRenderer.invoke(IPC_CHANNELS.browserActivate, tabId),
    close: (tabId) => ipcRenderer.invoke(IPC_CHANNELS.browserClose, tabId),
    listTabs: () => ipcRenderer.invoke(IPC_CHANNELS.browserListTabs),
    getControlState: () => ipcRenderer.invoke(IPC_CHANNELS.browserGetControlState),
    setVisible: (input) => ipcRenderer.invoke(IPC_CHANNELS.browserSetVisible, input),
  },
  update: {
    getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.updateGetStatus),
    check: () => ipcRenderer.invoke(IPC_CHANNELS.updateCheck),
    download: () => ipcRenderer.invoke(IPC_CHANNELS.updateDownload),
    install: () => ipcRenderer.invoke(IPC_CHANNELS.updateInstall),
    openDownload: () => ipcRenderer.invoke(IPC_CHANNELS.updateOpenDownload),
    onEvent: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, status: UpdateStatus) => listener(status);
      ipcRenderer.on(IPC_CHANNELS.updateEvent, handler);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.updateEvent, handler);
    },
  },
  maintenance: {
    exportData: () => ipcRenderer.invoke(IPC_CHANNELS.maintenanceExportData),
    exportDiagnostics: () => ipcRenderer.invoke(IPC_CHANNELS.maintenanceExportDiagnostics),
    restoreData: () => ipcRenderer.invoke(IPC_CHANNELS.maintenanceRestoreData),
  },
  routines: {
    board: () => ipcRenderer.invoke(IPC_CHANNELS.routinesBoard),
    save: (input) => ipcRenderer.invoke(IPC_CHANNELS.routinesSave, input),
    delete: (routineId) => ipcRenderer.invoke(IPC_CHANNELS.routinesDelete, routineId),
    fire: (routineId, requestId) =>
      ipcRenderer.invoke(IPC_CHANNELS.routinesFire, routineId, requestId),
    approve: (occurrenceId, sha256) =>
      ipcRenderer.invoke(IPC_CHANNELS.routinesApprove, occurrenceId, sha256),
    reject: (occurrenceId) => ipcRenderer.invoke(IPC_CHANNELS.routinesReject, occurrenceId),
    reconcile: (occurrenceId) => ipcRenderer.invoke(IPC_CHANNELS.routinesReconcile, occurrenceId),
    configureWebhook: (routineId, publicKeyPem) =>
      ipcRenderer.invoke(IPC_CHANNELS.routinesConfigureWebhook, routineId, publicKeyPem),
    runMissed: (routineId, identity) =>
      ipcRenderer.invoke(IPC_CHANNELS.routinesRunMissed, routineId, identity),
    dismissMissed: (routineId) => ipcRenderer.invoke(IPC_CHANNELS.routinesDismissMissed, routineId),
  },
  research: {
    board: (botId) => ipcRenderer.invoke(IPC_CHANNELS.researchBoard, botId ?? null),
    conversation: (runId) => ipcRenderer.invoke(IPC_CHANNELS.researchConversation, runId),
    revoke: (botId, url) => ipcRenderer.invoke(IPC_CHANNELS.researchRevoke, botId, url),
    cancel: (runId) => ipcRenderer.invoke(IPC_CHANNELS.researchCancel, runId),
    openCapture: (runId, url) => ipcRenderer.invoke(IPC_CHANNELS.researchOpenCapture, runId, url),
    openPage: (url) => ipcRenderer.invoke(IPC_CHANNELS.researchOpenPage, url),
  },
  workflows: {
    board: () => ipcRenderer.invoke(IPC_CHANNELS.workflowsBoard),
    save: (input) => ipcRenderer.invoke(IPC_CHANNELS.workflowsSave, input),
    activate: (id, expectedRevision) =>
      ipcRenderer.invoke(IPC_CHANNELS.workflowsActivate, id, expectedRevision),
    discardDraft: (id) => ipcRenderer.invoke(IPC_CHANNELS.workflowsDiscardDraft, id),
    setPaused: (id, paused) => ipcRenderer.invoke(IPC_CHANNELS.workflowsSetPaused, id, paused),
    remove: (id) => ipcRenderer.invoke(IPC_CHANNELS.workflowsRemove, id),
    retryStep: (runId) => ipcRenderer.invoke(IPC_CHANNELS.workflowsRetryStep, runId),
    stopStep: (runId) => ipcRenderer.invoke(IPC_CHANNELS.workflowsStopStep, runId),
    closeRound: (runId) => ipcRenderer.invoke(IPC_CHANNELS.workflowsCloseRound, runId),
    rerunSource: (runId, routineId) =>
      ipcRenderer.invoke(IPC_CHANNELS.workflowsRerunSource, runId, routineId),
    continuePartial: (runId, routineId) =>
      ipcRenderer.invoke(IPC_CHANNELS.workflowsContinuePartial, runId, routineId),
    session: (sessionId) => ipcRenderer.invoke(IPC_CHANNELS.workflowsSession, sessionId),
  },
  email: {
    board: () => ipcRenderer.invoke(IPC_CHANNELS.emailBoard),
    connect: (input) => ipcRenderer.invoke(IPC_CHANNELS.emailConnect, input),
    disconnect: () => ipcRenderer.invoke(IPC_CHANNELS.emailDisconnect),
    previewConversationSend: (botId, messageId) =>
      ipcRenderer.invoke(IPC_CHANNELS.emailPreviewConversationSend, botId, messageId),
    sendConversation: (input) => ipcRenderer.invoke(IPC_CHANNELS.emailSendConversation, input),
    confirm: (sendId, sha256, to) =>
      ipcRenderer.invoke(IPC_CHANNELS.emailConfirm, sendId, sha256, to),
    retry: (sendId) => ipcRenderer.invoke(IPC_CHANNELS.emailRetry, sendId),
    reconcile: (sendId) => ipcRenderer.invoke(IPC_CHANNELS.emailReconcile, sendId),
    declareNotSent: (sendId) => ipcRenderer.invoke(IPC_CHANNELS.emailDeclareNotSent, sendId),
  },
  groups: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.groupsList),
    get: (groupId) => ipcRenderer.invoke(IPC_CHANNELS.groupsGet, groupId),
    create: (title) => ipcRenderer.invoke(IPC_CHANNELS.groupsCreate, title ?? null),
    rename: (groupId, title) => ipcRenderer.invoke(IPC_CHANNELS.groupsRename, groupId, title),
    remove: (groupId) => ipcRenderer.invoke(IPC_CHANNELS.groupsRemove, groupId),
    invite: (input) => ipcRenderer.invoke(IPC_CHANNELS.groupsInvite, input),
    setExcerpt: (groupId, participationId, selection) =>
      ipcRenderer.invoke(IPC_CHANNELS.groupsSetExcerpt, groupId, participationId, selection),
    setParticipantModel: (groupId, participationId, model) =>
      ipcRenderer.invoke(IPC_CHANNELS.groupsSetParticipantModel, groupId, participationId, model),
    removeParticipant: (groupId, participationId) =>
      ipcRenderer.invoke(IPC_CHANNELS.groupsRemoveParticipant, groupId, participationId),
    preview: (groupId) => ipcRenderer.invoke(IPC_CHANNELS.groupsPreview, groupId),
    status: () => ipcRenderer.invoke(IPC_CHANNELS.groupsStatus),
    start: (input) => ipcRenderer.invoke(IPC_CHANNELS.groupsStart, input),
    say: (input) => ipcRenderer.invoke(IPC_CHANNELS.groupsSay, input),
    pause: (groupId) => ipcRenderer.invoke(IPC_CHANNELS.groupsPause, groupId),
    resume: (groupId) => ipcRenderer.invoke(IPC_CHANNELS.groupsResume, groupId),
    skip: (groupId) => ipcRenderer.invoke(IPC_CHANNELS.groupsSkip, groupId),
    retry: (groupId, callId) => ipcRenderer.invoke(IPC_CHANNELS.groupsRetry, groupId, callId),
    decideAction: (input) => ipcRenderer.invoke(IPC_CHANNELS.groupsDecideAction, input),
    checkActions: (groupId) => ipcRenderer.invoke(IPC_CHANNELS.groupsCheckActions, groupId),
    onChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, change: GroupsChange) => listener(change);
      ipcRenderer.on(IPC_CHANNELS.groupsChanged, handler);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.groupsChanged, handler);
    },
  },
};

contextBridge.exposeInMainWorld("openbot", openbotApi);
