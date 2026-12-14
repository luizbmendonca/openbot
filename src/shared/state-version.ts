/**
 * Whether a stored file's `version` was written by a newer build than the one that reads it. Such a
 * file must never be reset or overwritten: the newer build still needs it.
 */
export function isNewerStateVersion(version: unknown, supported: number): boolean {
  return typeof version === "number" && Number.isFinite(version) && version > supported;
}
