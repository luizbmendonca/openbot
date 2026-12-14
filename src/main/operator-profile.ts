import { isAbsolute, join } from "node:path";

export function operatorProfile(
  appData: string,
  home: string,
  packaged: boolean,
  override?: string,
) {
  const name = packaged ? "OpenBot Operador" : "OpenBot Operador Dev";
  if (override && !isAbsolute(override)) throw new Error("Profile directory must be absolute.");
  return {
    userData: override || join(appData, name),
    workspaceParent: override || home,
    workspaceName: override ? "Workspace" : name,
  };
}
