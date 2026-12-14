import { join } from "node:path";
import { DEVELOPMENT_USER_DATA_FOLDER, USER_DATA_FOLDER } from "../shared/branding";

/**
 * Electron derives the default userData folder from the product name. The product is now called
 * Bastion, so the folder is pinned to the one existing installations already use.
 */
export function userDataPath(appDataPath: string, isPackaged: boolean): string {
  return join(appDataPath, isPackaged ? USER_DATA_FOLDER : DEVELOPMENT_USER_DATA_FOLDER);
}
