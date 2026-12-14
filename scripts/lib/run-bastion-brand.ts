/**
 * The steps of scripts/prepare-bastion-brand.ts, injectable for tests: the icons, the avatar pack,
 * then (macOS) the development Electron.app. Branding runs only when the icons step succeeded.
 */
export interface BastionBrandSteps {
  icons: () => Promise<unknown>;
  avatarPack: () => Promise<unknown>;
  brandElectron: () => Promise<unknown>;
  /** --postinstall: warn instead of throwing, so `bun install` never breaks. */
  neverFail: boolean;
  log?: (message: string) => void;
}

export async function runBastionBrand(steps: BastionBrandSteps): Promise<void> {
  const log = steps.log ?? console.warn;

  async function step(label: string, action: () => Promise<unknown>): Promise<boolean> {
    try {
      await action();
      return true;
    } catch (error) {
      if (!steps.neverFail) throw error;
      log(`Bastion brand: ${label} failed (${describe(error)}); continuing.`);
      return false;
    }
  }

  const iconsReady = await step("icons", steps.icons);
  await step("avatar pack", steps.avatarPack);
  if (!iconsReady) {
    log("Bastion brand: development Electron.app not branded because the icons step failed.");
    return;
  }
  try {
    await steps.brandElectron();
  } catch (error) {
    // Branding the development Electron.app is cosmetic: never break install, dev or build for it.
    log(`Bastion brand: development Electron.app not branded (${describe(error)}).`);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
