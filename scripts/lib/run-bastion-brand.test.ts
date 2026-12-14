// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { runBastionBrand } from "./run-bastion-brand";

const ok = () => vi.fn(async () => undefined);
const failing = (message: string) =>
  vi.fn(async () => {
    throw new Error(message);
  });

describe("runBastionBrand", () => {
  it("brands the development Electron.app after the icons and avatar pack", async () => {
    const brandElectron = ok();
    await runBastionBrand({ icons: ok(), avatarPack: ok(), brandElectron, neverFail: true });
    expect(brandElectron).toHaveBeenCalledTimes(1);
  });

  it("skips branding when the icons step failed, still preparing the avatar pack", async () => {
    const avatarPack = ok();
    const brandElectron = ok();
    const log = vi.fn();
    await expect(
      runBastionBrand({
        icons: failing("offline"),
        avatarPack,
        brandElectron,
        neverFail: true,
        log,
      }),
    ).resolves.toBeUndefined();
    expect(avatarPack).toHaveBeenCalledTimes(1);
    expect(brandElectron).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("offline"));
  });

  it("fails when the icons step fails outside --postinstall", async () => {
    const brandElectron = ok();
    await expect(
      runBastionBrand({
        icons: failing("bad source"),
        avatarPack: ok(),
        brandElectron,
        neverFail: false,
        log: () => undefined,
      }),
    ).rejects.toThrow("bad source");
    expect(brandElectron).not.toHaveBeenCalled();
  });

  it("never fails because branding the development Electron.app failed", async () => {
    const log = vi.fn();
    await expect(
      runBastionBrand({
        icons: ok(),
        avatarPack: ok(),
        brandElectron: failing("no electron"),
        neverFail: false,
        log,
      }),
    ).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("no electron"));
  });
});
