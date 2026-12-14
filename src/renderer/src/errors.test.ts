import { describe, expect, it } from "vitest";
import { errorMessage } from "./errors";

describe("errorMessage", () => {
  it("strips the prefix Electron adds to errors from the main process", () => {
    expect(
      errorMessage(
        new Error(
          "Error invoking remote method 'agent:update-bot': Error: The instructions are too long.",
        ),
        "Could not save.",
      ),
    ).toBe("The instructions are too long.");
    expect(
      errorMessage(new Error("Error invoking remote method 'agent:x': TypeError: Bad input"), "x"),
    ).toBe("Bad input");
  });

  it("keeps other messages and falls back when there is none", () => {
    expect(errorMessage(new Error("Plain failure"), "Could not save.")).toBe("Plain failure");
    expect(errorMessage(null, "Could not save.")).toBe("Could not save.");
  });
});
