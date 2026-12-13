// @vitest-environment node

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_NAME } from "../shared/branding";
import { userDataPath } from "./user-data";

describe("userDataPath", () => {
  it("keeps packaged data in the existing OpenBot folder after the Bastion rename", () => {
    expect(APP_NAME).toBe("Bastion");
    expect(userDataPath("/appdata", true)).toBe(join("/appdata", "OpenBot"));
  });

  it("keeps development data separate from installed data", () => {
    expect(userDataPath("/appdata", false)).toBe(join("/appdata", "OpenBot Dev"));
  });
});
