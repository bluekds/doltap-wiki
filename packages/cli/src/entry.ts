import { fileURLToPath } from "node:url";

/**
 * The JS file the Windows scheduled task runs with node: the bootstrap (main.js), which silences node:sqlite's
 * ExperimentalWarning before cli.js loads. Running cli.js directly left that warning at the end of every sync.log run.
 */
export function windowsSchedulerEntry(): string {
  return fileURLToPath(new URL("./main.js", import.meta.url));
}
