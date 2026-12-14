// @vitest-environment node

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_NAME } from "../shared/branding";
import { resolveUserDataPath, userDataPath } from "./user-data";

describe("userDataPath", () => {
  it("keeps packaged data in the existing OpenBot folder after the Bastion rename", () => {
    expect(APP_NAME).toBe("Bastion");
    expect(userDataPath("/appdata", true)).toBe(join("/appdata", "OpenBot"));
  });

  it("keeps development data separate from installed data", () => {
    expect(userDataPath("/appdata", false)).toBe(join("/appdata", "OpenBot Dev"));
  });
});

describe("resolveUserDataPath", () => {
  it("keeps the pinned folder without an override", () => {
    expect(resolveUserDataPath({ appDataPath: "/appdata", isPackaged: true })).toBe(
      join("/appdata", "OpenBot"),
    );
    expect(
      resolveUserDataPath({
        appDataPath: "/appdata",
        isPackaged: false,
        userDataDirSwitch: "",
        environmentOverride: "  ",
      }),
    ).toBe(join("/appdata", "OpenBot Dev"));
  });

  it("respects --user-data-dir before OPENBOT_USER_DATA_DIR", () => {
    expect(
      resolveUserDataPath({
        appDataPath: "/appdata",
        isPackaged: true,
        userDataDirSwitch: "/tmp/switch",
        environmentOverride: "/tmp/env",
      }),
    ).toBe("/tmp/switch");
    expect(
      resolveUserDataPath({
        appDataPath: "/appdata",
        isPackaged: true,
        environmentOverride: "/tmp/env",
      }),
    ).toBe("/tmp/env");
  });
});
