import { type BrowserWindow, dialog } from "electron";
import type { RoutineService } from "../backend/routines";
import type { ApprovalOptions, RoutineDraft } from "../shared/routines";
import { handleTrusted } from "./trusted-ipc";

export function registerRoutineIpc(
  service: RoutineService,
  owner: (value: unknown) => string,
  window: () => BrowserWindow | null,
) {
  handleTrusted("routine:list", (bot) => service.list(owner(bot)));
  handleTrusted("routine:save", (bot, id: string | null, version: number, flow: RoutineDraft) =>
    service.save(owner(bot), id, version, flow),
  );
  handleTrusted("routine:revoke-file", (bot, id: string) => service.revokeFile(owner(bot), id));
  handleTrusted("routine:file", async (bot) => {
    const id = owner(bot),
      parent = window();
    if (!parent) throw new Error("Desktop window unavailable.");
    const result = await dialog.showOpenDialog(parent, {
      properties: ["openFile"],
      title: "Select a workflow text file",
    });
    return result.canceled ? null : service.selectFile(id, result.filePaths[0]);
  });
  handleTrusted("routine:trigger", (bot, id: string, request: string) =>
    service.trigger(owner(bot), id, request),
  );
  handleTrusted("routine:browser", (bot, id: string) => service.advanceBrowser(owner(bot), id));
  handleTrusted("routine:webhook", (bot, id: string, key: string | null) =>
    service.configureWebhook(owner(bot), id, key),
  );
  handleTrusted("routine:approve", (bot, id: string, hash: string, options?: ApprovalOptions) =>
    service.approve(owner(bot), id, hash, options),
  );
  handleTrusted("routine:revoke-approval", (bot, id: string) =>
    service.revokeApproval(owner(bot), id),
  );
  handleTrusted("routine:publish", (bot, id: string) => service.publish(owner(bot), id));
  handleTrusted("routine:record-receipt", (bot, id: string, receipt: string) =>
    service.recordReceipt(owner(bot), id, receipt),
  );
  handleTrusted("routine:reconcile", (bot, id: string) => service.reconcile(owner(bot), id));
  handleTrusted("routine:revise", (bot, id: string) => service.revise(owner(bot), id));
}
