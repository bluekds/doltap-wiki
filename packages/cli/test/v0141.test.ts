import { describe, expect, it } from "vitest";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { windowsSchedulerEntry } from "../src/entry.js";

/**
 * 0.14.1: the Windows task ran cli.js directly, skipping the main.js bootstrap that silences node:sqlite's
 * ExperimentalWarning, so every sync.log run ended with that warning. The task now runs main.js.
 */
describe("Windows scheduler entry", () => {
  it("is the bootstrap next to the CLI module, not the CLI module itself", () => {
    const entry = windowsSchedulerEntry();
    expect(basename(entry)).toBe("main.js");
    expect(dirname(entry)).toBe(dirname(fileURLToPath(new URL("../src/cli.ts", import.meta.url))));
  });
});
