import { execFile } from "node:child_process";
import { copyFile, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { BASTION_ICNS_SHA256, sha256 } from "./bastion-brand";

/**
 * Brands the development Electron.app in node_modules/electron/dist on macOS, so `bun run dev` and
 * the e2e runs (`require("electron")`) show "Bastion" in the menu bar and the Bastion icon in the
 * Dock. `app.setName` cannot change the macOS menu-bar name: it comes from CFBundleName.
 *
 * Only the display name and the icon change. CFBundleIdentifier, CFBundleExecutable and the helper
 * apps keep their Electron names, so `require("electron")`, electron-vite and Electron's helper
 * lookup keep working. Packaging is unaffected: electron-builder unpacks its own Electron zip and
 * rewrites Info.plist and the icon itself.
 */
export const DEV_APP_NAME = "Bastion";

export type CommandRunner = (command: string, args: readonly string[]) => Promise<void>;

export interface BrandDevElectronOptions {
  /** node_modules/electron/dist */
  distDir: string;
  /** build/bastion/icon.icns; used only when it matches the pinned SHA-256. */
  icnsPath: string;
  /** Tests only. Defaults to the pinned hash; BASTION_BRAND_CHECKSUMS is deliberately ignored. */
  expectedIcnsSha256?: string;
  platform?: NodeJS.Platform;
  /** Reads BASTION_SKIP_DEV_ELECTRON_BRAND. Defaults to process.env. */
  env?: Partial<Record<string, string | undefined>>;
  name?: string;
  run?: CommandRunner;
  /** Warnings. */
  log?: (message: string) => void;
  info?: (message: string) => void;
}

export type BrandDevElectronResult = "branded" | "cached" | "skipped" | "failed";

/** Outside the sealed bundle, so writing it does not invalidate the ad-hoc signature. */
export const MARKER_FILE = ".bastion-brand.json";
/** Copies of the files the branding edits, restored if any step before the re-sign fails. */
export const PLIST_BACKUP_FILE = ".bastion-brand.Info.plist.bak";
export const ICON_BACKUP_FILE = ".bastion-brand.electron.icns.bak";
export const SKIP_ENV = "BASTION_SKIP_DEV_ELECTRON_BRAND";

const execFileAsync = promisify(execFile);

export const defaultRunner: CommandRunner = async (command, args) => {
  await execFileAsync(command, [...args]);
};

export async function brandDevElectron(
  options: BrandDevElectronOptions,
): Promise<BrandDevElectronResult> {
  if ((options.platform ?? process.platform) !== "darwin") return "skipped";
  const log = options.log ?? console.warn;
  const info = options.info ?? console.info;
  const name = options.name ?? DEV_APP_NAME;
  const run = options.run ?? defaultRunner;
  if ((options.env ?? process.env)[SKIP_ENV] === "1") {
    info(`${SKIP_ENV}=1: leaving the development Electron.app unbranded.`);
    return "skipped";
  }
  const app = join(options.distDir, "Electron.app");
  const plist = join(app, "Contents", "Info.plist");
  const bundleIcon = join(app, "Contents", "Resources", "electron.icns");
  const markerPath = join(options.distDir, MARKER_FILE);

  const icns = await readOptional(options.icnsPath);
  if (!icns) return "skipped";
  const iconHash = sha256(icns);
  if (iconHash !== (options.expectedIcnsSha256 ?? BASTION_ICNS_SHA256)) {
    log(`${options.icnsPath} does not match the pinned checksum; Electron.app not branded.`);
    return "skipped";
  }
  const infoPlist = await readOptional(plist);
  if (!infoPlist) return "skipped";

  const marker = await readOptional(markerPath);
  if (marker && (await markerMatches(marker, { name, iconHash, plist, bundleIcon }))) {
    return "cached";
  }

  const backups = [
    { original: plist, backup: join(options.distDir, PLIST_BACKUP_FILE) },
    { original: bundleIcon, backup: join(options.distDir, ICON_BACKUP_FILE) },
  ];
  let keepBackups = false;
  try {
    for (const { original, backup } of backups) await copyFile(original, backup);
    try {
      await run("/usr/bin/plutil", ["-replace", "CFBundleName", "-string", name, plist]);
      await run("/usr/bin/plutil", ["-replace", "CFBundleDisplayName", "-string", name, plist]);
      await copyFile(options.icnsPath, bundleIcon);
      await run("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", app]);
    } catch (error) {
      // The untouched originals still match the bundle's original signature.
      try {
        for (const { original, backup } of backups) await copyFile(backup, original);
      } catch (restoreError) {
        keepBackups = true;
        throw new Error(
          `${describe(error)}; restoring the originals failed (${describe(restoreError)}), copies kept in ${options.distDir}`,
        );
      }
      throw error;
    }
    // A new modification time makes the Dock and LaunchServices pick up the new name and icon.
    await run("/usr/bin/touch", [app]);
    const branded = await readOptional(plist);
    await writeFile(
      markerPath,
      `${JSON.stringify({ name, iconHash, plistHash: branded ? sha256(branded) : null })}\n`,
    );
  } catch (error) {
    log(
      `Could not brand the development Electron.app as ${name} (${describe(error)}); continuing.`,
    );
    return "failed";
  } finally {
    if (!keepBackups)
      await Promise.all(backups.map(({ backup }) => rm(backup, { force: true }).catch(() => {})));
  }
  return "branded";
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function markerMatches(
  marker: Buffer,
  current: { name: string; iconHash: string; plist: string; bundleIcon: string },
): Promise<boolean> {
  let recorded: unknown;
  try {
    recorded = JSON.parse(marker.toString("utf8"));
  } catch {
    return false;
  }
  if (!recorded || typeof recorded !== "object") return false;
  const { name, iconHash, plistHash } = recorded as Record<string, unknown>;
  if (name !== current.name || iconHash !== current.iconHash) return false;
  // Electron reinstalls replace the bundle; the marker alone must not hide that.
  const [plist, icon] = await Promise.all([
    readOptional(current.plist),
    readOptional(current.bundleIcon),
  ]);
  return !!plist && !!icon && sha256(plist) === plistHash && sha256(icon) === current.iconHash;
}

async function readOptional(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}
