import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import { resolveConfig, windowsSyncScript, type WikiConfig } from "../src/index.js";
import { makeWikiCopy, type Fixture } from "./helpers.js";

/**
 * 0.14.1, from the Windows client: every scheduled run flashed a console window, because the Task Scheduler
 * started sync.cmd in a new visible console. The task now starts it through `conhost.exe --headless`.
 */
let fx: Fixture;
let cfg: WikiConfig;
beforeEach(() => { fx = makeWikiCopy(); cfg = resolveConfig({ root: fx.dir, noSync: true }); });
afterEach(() => fx.cleanup());

describe("Windows scheduled sync runs without a window", () => {
  it("starts the wrapper script through a headless console host", () => {
    const w = windowsSyncScript(cfg, "C:\\npm\\node_modules\\doltap-wiki\\dist\\main.js", "C:\\nodejs\\node.exe");
    expect(w.script).toBe(join(cfg.stateDir, "sync.cmd"));
    expect(w.taskRun).toBe(`conhost.exe --headless "${w.script}"`);
  });
});
