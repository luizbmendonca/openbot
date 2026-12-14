import { isAbsolute, join, resolve } from "node:path";
import { DEVELOPMENT_USER_DATA_FOLDER, USER_DATA_FOLDER } from "../shared/branding";

/**
 * Electron derives the default userData folder from the product name. The product is now called
 * Bastion, so the folder is pinned to the one existing installations already use.
 */
export function userDataPath(appDataPath: string, isPackaged: boolean): string {
  return join(appDataPath, isPackaged ? USER_DATA_FOLDER : DEVELOPMENT_USER_DATA_FOLDER);
}

/**
 * The userData folder to pin. In an unpackaged build (development, E2E on the built app) an
 * explicit `--user-data-dir` switch wins, then the OPENBOT_USER_DATA_DIR environment variable;
 * otherwise the pinned product folder. A packaged app ignores both, so an installed copy always
 * keeps its data in the product folder.
 */
export function resolveUserDataPath(input: {
  appDataPath: string;
  isPackaged: boolean;
  userDataDirSwitch?: string;
  environmentOverride?: string;
}): string {
  const overrides = input.isPackaged ? [] : [input.userDataDirSwitch, input.environmentOverride];
  for (const candidate of overrides) {
    const value = candidate?.trim();
    if (value) return isAbsolute(value) ? value : resolve(value);
  }
  return userDataPath(input.appDataPath, input.isPackaged);
}
