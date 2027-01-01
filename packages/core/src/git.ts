import { execFile, execFileSync, type ExecFileSyncOptions } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { safePath } from "./safe.js";
import { fileURLToPath } from "node:url";
import type { WikiConfig } from "./config.js";
import { withWriteLock, withWriteLockIfFree } from "./lock.js";

/** Mask `user:password@` in URLs so git errors can be shown to callers (remote URLs may embed credentials). */
export function redactCredentials(text: string): string {
  return text.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+(?::[^\s/@]*)?@/gi, "$1***@");
}

export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export interface SyncReport {
  pulled: boolean;
  pushed: boolean;
  /** The remote could not be reached (DNS, connection, timeout). The commit is kept locally and pushed later. */
  offline: boolean;
  /** The remote answered but refused: authentication, permissions, wrong URL, missing repository. Needs a human. */
  remoteError?: string;
  conflicts: string[];
  messages: string[];
  /** Set once the commit of a write has landed; a failure after this point must not roll the files back. */
  committed?: boolean;
}

export function git(cfg: WikiConfig, args: string[], opts: { timeoutMs?: number; allowFail?: boolean } = {}): GitResult {
  const o: ExecFileSyncOptions = {
    cwd: cfg.root,
    encoding: "utf8",
    timeout: opts.timeoutMs ?? 30000,
    stdio: ["ignore", "pipe", "pipe"],
    // GIT_EDITOR=: works through git's bundled sh on every platform including Git for Windows.
    env: { ...process.env, GIT_EDITOR: ":", GIT_TERMINAL_PROMPT: "0" },
  };
  try {
    const stdout = execFileSync("git", args, o) as string;
    return { ok: true, stdout: stdout.trim(), stderr: "" };
  } catch (e) {
    const err = e as { stdout?: string | Buffer; stderr?: string | Buffer; message: string; killed?: boolean; signal?: string | null; code?: string };
    let stderr = String(err.stderr ?? err.message).trim();
    // A child killed by the timeout has empty stderr; name the cause so the remote failure is classified as offline.
    if (err.killed || err.signal || err.code === "ETIMEDOUT") stderr = `timed out after ${o.timeout}ms: git ${args.join(" ")}${stderr ? `\n${stderr}` : ""}`;
    const res = { ok: false, stdout: String(err.stdout ?? "").trim(), stderr };
    if (opts.allowFail) return res;
    throw new Error(redactCredentials(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`));
  }
}

/**
 * Files under the 0.x state dir (`<root>/.doltap/`) that git tracks. Since 0.10 the live state lives outside
 * the tree, so such a file can no longer become this machine's token or client list; it is still someone
 * committing what looks like private state into the shared repository, so sync and doctor report it.
 */
export function trackedStateFiles(cfg: WikiConfig): string[] {
  if (!isRepo(cfg)) return [];
  const rel = relative(cfg.root, cfg.legacyStateDir).split(sep).join("/");
  return git(cfg, ["ls-files", "--", rel], { allowFail: true }).stdout.split("\n").filter(Boolean).sort();
}

/** The warning other code puts in a sync report when state-looking files are tracked. */
export function trackedStateWarning(cfg: WikiConfig, files: string[]): string {
  const rel = relative(cfg.root, cfg.legacyStateDir).split(sep).join("/");
  return `${files.join(", ")} tracked by git (pushed by another clone?): doltap keeps its state in ${cfg.stateDir} and never reads these, but private files do not belong in the repository. Run git rm --cached -r ${rel} && git commit -m "untrack state"; if a real token was in there, rotate it on the machine it came from`;
}

export function isRepo(cfg: WikiConfig): boolean {
  return existsSync(join(cfg.root, ".git"));
}

export function hasRemote(cfg: WikiConfig): boolean {
  return git(cfg, ["remote"], { allowFail: true }).stdout.length > 0;
}

export function isDirty(cfg: WikiConfig, pathspec = "wiki"): boolean {
  return git(cfg, ["status", "--porcelain", "--", pathspec]).stdout.length > 0;
}

export interface SyncState {
  /** Last successful pull. */
  lastPull?: string;
  /** Last pull attempt, successful or not; auto-pull backs off from this so a dead remote is not retried on every read. */
  lastPullAttempt?: string;
  pendingPush?: boolean;
  /** When the remote was last found unreachable; writes skip the remote for cfg.autoPullMinutes after it. Cleared by any successful pull or push. */
  lastOffline?: string | null;
  /** The remote's last refusal of a push (authentication, a rejected commit), until a push goes through. */
  pushError?: string | null;
  /** When the current run of refused pushes started. */
  pushFailingSince?: string | null;
}

function statePath(cfg: WikiConfig): string {
  return join(cfg.stateDir, "sync.json");
}

export function readSyncState(cfg: WikiConfig): SyncState {
  try {
    return JSON.parse(readFileSync(statePath(cfg), "utf8")) as SyncState;
  } catch {
    return {};
  }
}

/** Merge `patch` into sync.json through a temp file and rename, so a concurrent reader never sees a torn file. */
export function writeSyncState(cfg: WikiConfig, patch: SyncState): void {
  const path = statePath(cfg);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...readSyncState(cfg), ...patch }, null, 2));
  renameSync(tmp, path);
}

/** Authentication, permission and URL problems: retrying will not help, a human must fix the remote or the credentials. */
function remoteErrorOf(stderr: string): string | null {
  const m = /permission denied|authentication failed|could not read username|invalid username or password|the requested url returned error: 40[134]|repository not found|does not appear to be a git repository|does not exist|repository '.*' not found|\[remote rejected\]|hook declined|protected branch|not allowed to push|insufficient permission|unpacker error|push declined|GH0\d\d/i.exec(stderr);
  if (!m) return null;
  const line = stderr.split("\n").find((l) => l.toLowerCase().includes(m[0].toLowerCase())) ?? m[0];
  return redactCredentials(line.replace(/^fatal:\s*/i, "").trim());
}

/** Network-level failures only; auth and URL errors are classified by remoteErrorOf first. */
function looksOffline(stderr: string): boolean {
  return /could not resolve|unable to access|connection|network|timed out|no route to host|Could not read from remote/i.test(stderr);
}

/** Classify a failed pull/push into the report. Returns true when it was handled (offline or remote error). */
function reportRemoteFailure(cfg: WikiConfig, report: SyncReport, verb: string, stderr: string): boolean {
  const err = remoteErrorOf(stderr);
  if (err) {
    report.remoteError = err;
    report.messages.push(`remote error: ${err} (${verb} skipped, commit saved locally)`);
    // Keep the first failure's time: "not pushed for two days" is what makes somebody look.
    if (verb === "push") writeSyncState(cfg, { pushError: err, pushFailingSince: readSyncState(cfg).pushFailingSince ?? new Date().toISOString() });
    return true;
  }
  if (looksOffline(stderr)) {
    report.offline = true;
    report.messages.push(`${verb} skipped: remote unreachable (commit saved locally)`);
    writeSyncState(cfg, { lastOffline: new Date().toISOString() });
    return true;
  }
  return false;
}

/**
 * Minutes since the remote was last found unreachable, when that is more recent than cfg.autoPullMinutes.
 * Writes use it to skip the remote outright: one timeout per interval, not one per write.
 */
export function remoteBackoffMinutes(cfg: WikiConfig): number | null {
  const iso = readSyncState(cfg).lastOffline;
  if (!iso) return null;
  const min = (Date.now() - Date.parse(iso)) / 60000;
  return Number.isFinite(min) && min >= 0 && min < cfg.autoPullMinutes ? min : null;
}

function deferForBackoff(cfg: WikiConfig, report: SyncReport, verb: string): boolean {
  const min = remoteBackoffMinutes(cfg);
  if (min === null) return false;
  report.offline = true;
  report.messages.push(`${verb} deferred: remote was unreachable ${Math.round(min)} min ago; the next sync retries (commit saved locally)`);
  return true;
}

/** Writes need a branch to commit on; a detached HEAD would orphan the commit while the report says it was saved. */
export function assertOnBranch(cfg: WikiConfig): void {
  if (!isRepo(cfg)) return;
  if (!git(cfg, ["symbolic-ref", "-q", "HEAD"], { allowFail: true }).ok) throw new Error("repository is on a detached HEAD; check out a branch (git checkout main) before writing");
}

/** One index stage of a path as raw bytes (attachments are binary; pages may exceed execFileSync's 1 MiB default). Null when the stage does not exist. */
function stageBytes(cfg: WikiConfig, stage: 2 | 3, file: string): Buffer | null {
  try {
    return execFileSync("git", ["show", `:${stage}:${file}`], { cwd: cfg.root, maxBuffer: 512 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  } catch {
    return null;
  }
}

/** `<name>.conflict-<host><ext>`, numbered (`-2`, `-3`, …) when a copy from an earlier conflict is still there. */
export function conflictCopyName(cfg: WikiConfig, file: string): string {
  const ext = extname(file);
  const stem = ext ? file.slice(0, -ext.length) : file;
  for (let n = 1; ; n++) {
    const name = `${stem}.conflict-${cfg.hostname}${n > 1 ? `-${n}` : ""}${ext}`;
    if (!existsSync(join(cfg.root, name))) return name;
  }
}

/**
 * Keep the upstream version (index stage 2) of one conflicted path. For anything under wiki/ (pages,
 * attachments, _meta files) the local version (stage 3) is preserved next to it as
 * `<name>.conflict-<host><ext>`, byte for byte; for files outside wiki/ (lockfiles, build config) the local
 * change is discarded, since only wiki/ is meant to be edited on client machines. Stage numbers are the
 * same for a rebase stop and for a failed autostash pop.
 */
/** Files doltap regenerates or rewrites whole: a conflict on them takes upstream and keeps no copy. */
export function isGeneratedPath(file: string): boolean {
  return /^wiki\/(Home\.md|[^/]+\/_index\.md|_meta\/reports\/[^/]+)$/.test(file);
}

function resolveOneConflict(cfg: WikiConfig, file: string, saved: string[]): void {
  const upstream = stageBytes(cfg, 2, file);
  const local = stageBytes(cfg, 3, file);
  // Hub lists are regenerated from the pages after every sync and an audit report is rewritten by the next
  // audit, so a copy of the local version would only be noise that no resolve tool accepts.
  const keepLocal = file.startsWith("wiki/") && !file.startsWith("wiki/.obsidian/") && !isGeneratedPath(file) && local !== null;
  const copy = keepLocal ? conflictCopyName(cfg, file) : null;
  if (copy) writeFileSync(join(cfg.root, copy), local!);
  if (upstream !== null) writeFileSync(join(cfg.root, file), upstream);
  else git(cfg, ["rm", "-q", "--", file], { allowFail: true });
  git(cfg, ["add", "--", file, ...(copy ? [copy] : [])], { allowFail: true });
  if (copy) saved.push(copy);
}

/** After `pull --autostash` fails to re-apply the stash, resolve the unmerged paths and drop the stash. */
function resolveAutostashConflicts(cfg: WikiConfig): string[] {
  const saved: string[] = [];
  const conflicted = git(cfg, ["diff", "--name-only", "--diff-filter=U"], { allowFail: true }).stdout.split("\n").filter(Boolean);
  for (const file of conflicted) resolveOneConflict(cfg, file, saved);
  // The resolved files are now staged; unstage so they stay plain working-tree edits (pages) or clean (others).
  git(cfg, ["reset", "-q"], { allowFail: true });
  const stashes = git(cfg, ["stash", "list"], { allowFail: true }).stdout;
  if (/autostash/i.test(stashes)) git(cfg, ["stash", "drop", "-q"], { allowFail: true });
  return saved;
}

/**
 * Resolve a rebase stopped on conflicts by keeping the upstream version of each conflicted file and
 * saving the replayed (local) version next to it as `<name>.conflict-<host>.md`.
 */
function resolveRebaseConflicts(cfg: WikiConfig): string[] {
  const saved: string[] = [];
  for (let guard = 0; guard < 20; guard++) {
    const conflicted = git(cfg, ["diff", "--name-only", "--diff-filter=U"], { allowFail: true }).stdout.split("\n").filter(Boolean);
    if (!conflicted.length) {
      const st = git(cfg, ["status", "--porcelain"], { allowFail: true }).stdout;
      if (!existsSync(join(cfg.root, ".git", "rebase-merge")) && !existsSync(join(cfg.root, ".git", "rebase-apply"))) break;
      if (!st) break;
    }
    for (const file of conflicted) resolveOneConflict(cfg, file, saved);
    const cont = git(cfg, ["rebase", "--continue"], { allowFail: true });
    if (cont.ok) break;
    if (/no rebase in progress/i.test(cont.stderr)) break;
    if (!/conflict/i.test(cont.stderr + cont.stdout) && !git(cfg, ["diff", "--name-only", "--diff-filter=U"], { allowFail: true }).stdout) {
      // Empty commit after taking upstream: skip it.
      git(cfg, ["rebase", "--skip"], { allowFail: true });
    }
  }
  return saved;
}

/** git pull --rebase --autostash. Returns a report; never throws on network failure. */
export function pull(cfg: WikiConfig, report: SyncReport = emptyReport(), o: { force?: boolean } = {}): SyncReport {
  if (cfg.noSync || !isRepo(cfg) || !hasRemote(cfg)) return report;
  if (!o.force && deferForBackoff(cfg, report, "pull")) return report;
  writeSyncState(cfg, { lastPullAttempt: new Date().toISOString() });
  const res = git(cfg, ["pull", "--rebase", "--autostash", "--quiet"], { allowFail: true, timeoutMs: cfg.remoteTimeoutMs });
  // A failed autostash re-apply exits 0 and only prints to stderr, so look at the index instead.
  const unmerged = git(cfg, ["diff", "--name-only", "--diff-filter=U"], { allowFail: true }).stdout.split("\n").filter(Boolean);
  const stashLeft = /autostash/i.test(git(cfg, ["stash", "list"], { allowFail: true }).stdout);
  if (res.ok || (unmerged.length && stashLeft)) {
    if (unmerged.length) {
      const saved = resolveAutostashConflicts(cfg);
      report.conflicts.push(...saved);
      report.messages.push(`autostash conflicted; upstream kept${saved.length ? `, local versions saved as: ${saved.join(", ")}` : ""}`);
    }
    report.pulled = true;
    writeSyncState(cfg, { lastPull: new Date().toISOString(), lastOffline: null });
    return report;
  }
  if (reportRemoteFailure(cfg, report, "pull", res.stderr)) return report;
  const output = res.stderr + res.stdout;
  if (/conflict/i.test(output)) {
    const saved = resolveRebaseConflicts(cfg);
    report.conflicts.push(...saved);
    report.pulled = true;
    report.messages.push(`pull had conflicts; local versions saved as: ${saved.join(", ") || "(none)"}`);
    writeSyncState(cfg, { lastPull: new Date().toISOString() });
    return report;
  }
  report.messages.push(redactCredentials(`pull failed: ${res.stderr}`));
  return report;
}

export function emptyReport(): SyncReport {
  return { pulled: false, pushed: false, offline: false, conflicts: [], messages: [] };
}

/** Trailer values come from config, env and the HTTP clients file; keep them to one token so nobody can forge a second trailer. */
export function trailerValue(s: string): string {
  return s.replace(/[\s\[\]]+/g, "-").replace(/^-+|-+$/g, "") || "unknown";
}

export function commitMessage(cfg: WikiConfig, action: string, id: string, extra?: string): string {
  const tags = [`[host:${trailerValue(cfg.hostname)}]`, `[agent:${trailerValue(cfg.agent)}]`];
  if (cfg.session) tags.push(`[session:${trailerValue(cfg.session)}]`);
  return `wiki: ${action} ${id}\n\n${tags.join(" ")}${extra ? "\n\n" + extra : ""}`;
}

/** git pathspecs are always forward-slash, even on Windows. */
const pathspec = (paths: string[]): string[] => paths.map((p) => p.split(sep).join("/"));

/**
 * Stage the given paths (relative to root), commit them, then push with rebase-retry. Only those paths go
 * into the commit: a file somebody else left staged (an earlier failed write, a hand `git add`) stays
 * staged and is never swept into a page commit under the wrong message.
 */
export function commitAndPush(cfg: WikiConfig, paths: string[], message: string, report: SyncReport = emptyReport()): SyncReport {
  if (!isRepo(cfg)) return report;
  const spec = pathspec(paths);
  git(cfg, ["add", "--", ...spec]);
  const staged = git(cfg, ["diff", "--cached", "--name-only", "--", ...spec], { allowFail: true }).stdout;
  if (!staged) {
    report.messages.push("nothing to commit");
    return report;
  }
  git(cfg, ["commit", "--quiet", "-m", message, "--", ...spec]);
  report.committed = true;
  if (cfg.noSync || !hasRemote(cfg)) return report;
  if (cfg.deferPush) {
    writeSyncState(cfg, { pendingPush: true });
    report.messages.push("push deferred to the background flusher");
    return report;
  }
  if (deferForBackoff(cfg, report, "push")) {
    writeSyncState(cfg, { pendingPush: true });
    return report;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = git(cfg, ["push", "--quiet"], { allowFail: true, timeoutMs: cfg.remoteTimeoutMs });
    if (res.ok) {
      report.pushed = true;
      writeSyncState(cfg, { pendingPush: false, lastOffline: null, pushError: null, pushFailingSince: null });
      return report;
    }
    if (reportRemoteFailure(cfg, report, "push", res.stderr)) {
      writeSyncState(cfg, { pendingPush: true });
      return report;
    }
    pull(cfg, report);
  }
  report.messages.push("push failed after 3 attempts (commit saved locally)");
  writeSyncState(cfg, { pendingPush: true });
  return report;
}

/**
 * Undo a write whose commit did not land: put the written file back to its previous bytes (or remove it when
 * it was new), take every other touched path (regenerated hubs) back to HEAD, and unstage them all, so the
 * tree is as clean as before the write and a retry is not refused as "exists".
 */
export function rollbackWrite(cfg: WikiConfig, written: { abs: string; before: Buffer | null }, touched: string[]): void {
  try {
    if (written.before === null) rmSync(written.abs, { force: true });
    else writeFileSync(written.abs, written.before);
  } catch { /* best effort; the caller rethrows the original error */ }
  if (!isRepo(cfg)) return;
  const spec = pathspec(touched);
  git(cfg, ["reset", "-q", "--", ...spec], { allowFail: true });
  const others = spec.filter((p) => resolve(cfg.root, p) !== written.abs);
  if (others.length) git(cfg, ["checkout", "--", ...others], { allowFail: true });
}

/** Push anything left over from an earlier offline write. */
export function pushPending(cfg: WikiConfig, report: SyncReport = emptyReport()): SyncReport {
  if (cfg.noSync || !isRepo(cfg) || !hasRemote(cfg)) return report;
  const ahead = git(cfg, ["rev-list", "--count", "@{u}..HEAD"], { allowFail: true });
  if (!ahead.ok || ahead.stdout === "0") return report;
  const res = git(cfg, ["push", "--quiet"], { allowFail: true, timeoutMs: cfg.remoteTimeoutMs });
  if (res.ok) {
    report.pushed = true;
    writeSyncState(cfg, { pendingPush: false, lastOffline: null, pushError: null, pushFailingSince: null });
  } else if (!reportRemoteFailure(cfg, report, "push", res.stderr)) report.messages.push(redactCredentials(`push failed: ${res.stderr}`));
  return report;
}

/**
 * Background push for a long-running process (the HTTP server): `git push` runs as a child process without
 * blocking the event loop, so requests keep being served. No wiki write lock is taken: a commit made during
 * the push simply stays pending and the next call pushes it. A rejected push (someone else pushed first)
 * pulls under the lock, then pushes once more.
 */
export async function pushPendingAsync(cfg: WikiConfig): Promise<SyncReport> {
  const report = emptyReport();
  if (cfg.noSync || !isRepo(cfg) || !hasRemote(cfg)) return report;
  const ahead = git(cfg, ["rev-list", "--count", "@{u}..HEAD"], { allowFail: true });
  if (!ahead.ok || ahead.stdout === "0") {
    if (readSyncState(cfg).pendingPush) writeSyncState(cfg, { pendingPush: false });
    return report;
  }
  if (deferForBackoff(cfg, report, "push")) return report;
  const run = () =>
    new Promise<GitResult>((resolve) => {
      execFile("git", ["push", "--quiet"], { cwd: cfg.root, encoding: "utf8", timeout: cfg.remoteTimeoutMs, env: { ...process.env, GIT_EDITOR: ":", GIT_TERMINAL_PROMPT: "0" } }, (err, stdout, stderr) =>
        resolve({ ok: !err, stdout: String(stdout ?? "").trim(), stderr: String(stderr ?? "").trim() || (err ? String(err.message) : "") }),
      );
    });
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await run();
    if (res.ok) {
      report.pushed = true;
      // A commit made while the push ran is still ahead: leave it pending for the next pass.
      const left = git(cfg, ["rev-list", "--count", "@{u}..HEAD"], { allowFail: true });
      writeSyncState(cfg, { pendingPush: left.ok && left.stdout !== "0", lastOffline: null, pushError: null, pushFailingSince: null });
      return report;
    }
    if (reportRemoteFailure(cfg, report, "push", res.stderr)) return report;
    report.messages.push(redactCredentials(`push rejected, pulling first: ${res.stderr.split("\n").find((l) => /rejected|fetch first|non-fast-forward/i.test(l)) ?? res.stderr.slice(0, 120)}`));
    if (attempt === 0) withWriteLock(cfg, () => pull(cfg, report, { force: true }));
  }
  report.messages.push("push failed after a pull (commit kept locally; the scheduler retries)");
  return report;
}

export interface Unpushed {
  /** Commits on this clone the remote does not have (as of the last fetch). */
  count: number;
  /** Commit date of the oldest of them (ISO), null when there are none. */
  oldest: string | null;
  /** The remote's last refusal, when pushes are being refused rather than merely waiting. */
  error: string | null;
  /** When the refusals started (ISO). */
  since: string | null;
}

/** What this clone has not delivered, and why. Read-only; nothing is fetched. */
export function unpushed(cfg: WikiConfig): Unpushed {
  const none: Unpushed = { count: 0, oldest: null, error: null, since: null };
  if (!isRepo(cfg) || !hasRemote(cfg)) return none;
  const log = git(cfg, ["log", "--format=%cI", "@{u}..HEAD"], { allowFail: true });
  const dates = log.ok ? log.stdout.split("\n").filter(Boolean) : [];
  if (!dates.length) return none;
  const st = readSyncState(cfg);
  return { count: dates.length, oldest: dates[dates.length - 1], error: st.pushError ?? null, since: st.pushFailingSince ?? null };
}

/** What to do about a refused push, for the errors whose fix is not obvious from the remote's own words. */
export function pushErrorHint(error: string): string {
  if (/GH007/i.test(error)) return "GitHub refuses the commit email: set this clone's user.email to your GitHub noreply address (git config user.email <id>+<login>@users.noreply.github.com), re-author the unpushed commits with it, then doltap sync";
  if (/permission denied|authentication failed|could not read username|invalid username or password|40[13]/i.test(error)) return "fix this machine's git credentials for the remote, then doltap sync";
  return "fix what the remote reports, then doltap sync";
}

/** One line for sync, doctor and `schedule status`; null when nothing is stuck. */
export function unpushedWarning(u: Unpushed): string | null {
  if (!u.count) return null;
  const hours = u.oldest ? (Date.now() - Date.parse(u.oldest)) / 3600000 : 0;
  // Commits waiting for an unreachable remote are normal for a while; a refusal never fixes itself.
  if (!u.error && hours < 24) return null;
  const since = (u.since ?? u.oldest ?? "").slice(0, 10);
  return `${u.count} commit(s) not pushed${since ? ` since ${since}` : ""}${u.error ? `: ${u.error}; ${pushErrorHint(u.error)}` : "; other machines do not see them until a push goes through (doltap sync)"}`;
}

/** Full sync: pull (resolving conflicts) then push anything pending. Always tries the remote, even during a backoff. */
export function syncAll(cfg: WikiConfig): SyncReport {
  return withWriteLock(cfg, () => {
    const report = emptyReport();
    pull(cfg, report, { force: true });
    pushPending(cfg, report);
    const stuck = report.pushed ? null : unpushedWarning(unpushed(cfg));
    if (stuck) report.messages.push(`WARNING: ${stuck}`);
    const tracked = trackedStateFiles(cfg);
    if (tracked.length) report.messages.push(`WARNING: ${trackedStateWarning(cfg, tracked)}`);
    for (const w of obsidianWarnings(cfg)) report.messages.push(`WARNING: ${w}`);
    return report;
  });
}

const SKELETON_OBSIDIAN = fileURLToPath(new URL("../skeleton/wiki/dot.obsidian/", import.meta.url));

/**
 * The shared Obsidian config is pushed by every collaborator and runs on every machine that opens the vault
 * (security audit S9). Report what would run code there: a tracked plugin binary (`plugins/<x>/main.js`,
 * normally ignored), a community plugin the skeleton does not ship, and DataviewJS switched on. Doltap never
 * executes any of it; the warning is for the human who opens the vault.
 */
export function obsidianWarnings(cfg: WikiConfig): string[] {
  const dir = join(cfg.wikiDir, ".obsidian");
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  if (isRepo(cfg)) {
    const tracked = git(cfg, ["ls-files", "--", "wiki/.obsidian/plugins"], { allowFail: true }).stdout.split("\n").filter((f) => /\/(main|styles)\.(js|css)$/.test(f) || f.endsWith("/manifest.json"));
    const js = tracked.filter((f) => f.endsWith(".js"));
    if (js.length) out.push(`${js.join(", ")} tracked in git: a plugin binary pushed by a collaborator runs on every machine that opens the vault (git rm --cached it; the skeleton .gitignore excludes it)`);
  }
  // A pushed symlink here (the file, `.obsidian/` itself or `plugins/`) would make this read, and echo into
  // the warning, any JSON file on the host: every component below the root is checked (0.11.2, 0.13.2).
  const linked = new Set<string>();
  const readJson = (p: string): unknown => {
    try {
      safePath(cfg.root, p);
    } catch (e) {
      const msg = `${e instanceof Error ? e.message : String(e)}; check who pushed it`;
      if (!linked.has(msg)) { linked.add(msg); out.push(msg); }
      return null;
    }
    try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; }
  };
  const have = readJson(join(dir, "community-plugins.json"));
  let skel: unknown = null;
  try { skel = JSON.parse(readFileSync(join(SKELETON_OBSIDIAN, "community-plugins.json"), "utf8")); } catch { /* skeleton missing: nothing to compare */ }
  if (Array.isArray(have) && Array.isArray(skel)) {
    const extra = have.filter((p) => !skel.includes(p));
    if (extra.length) out.push(`community-plugins.json enables plugins the skeleton does not ship: ${extra.map(String).join(", ")} (every enabled plugin runs with Node access in Obsidian; remove the entry unless you installed it yourself)`);
  }
  const dv = readJson(join(dir, "plugins", "dataview", "data.json")) as Record<string, unknown> | null;
  for (const key of ["enableDataviewJs", "enableInlineDataviewJs"]) if (dv && dv[key] === true) out.push(`${key} is on in .obsidian/plugins/dataview/data.json: a dataviewjs block in any pushed page runs JavaScript when the vault is opened (set it to false)`);
  return out;
}

/** Pull if the last pull is older than cfg.autoPullMinutes. Cheap no-op otherwise. */
export function maybeAutoPull(cfg: WikiConfig): SyncReport {
  const report = emptyReport();
  if (cfg.noSync || cfg.autoPullMinutes <= 0) return report;
  const st = readSyncState(cfg);
  const ageMin = (iso?: string) => (iso ? (Date.now() - Date.parse(iso)) / 60000 : Infinity);
  // Back off from the last attempt, not only the last success: a hanging or dead remote costs one timeout per interval, not one per read.
  if (ageMin(st.lastPull) < cfg.autoPullMinutes || ageMin(st.lastPullAttempt) < cfg.autoPullMinutes) return report;
  // Never rebase the tree under another process's write; the next read after it finishes will pull.
  const r = withWriteLockIfFree(cfg, () => pull(cfg, report));
  if (!r.ran) report.messages.push("auto-pull skipped: another doltap write is in progress");
  return report;
}

/**
 * For each page, how many section edits (`wiki: update <id>` with a `section:` note) were committed since its
 * summary was last written (created, rewritten, restored, or `meta: … summary`). Read from doltap's own
 * commit messages in one `git log`; edits made by hand in an editor are not counted either way.
 */
export function sectionEditsSinceSummary(cfg: WikiConfig, id?: string): Map<string, number> {
  const out = new Map<string, number>();
  if (!isRepo(cfg)) return out;
  const spec = id ? `wiki/${id}.md` : "wiki";
  const log = git(cfg, ["log", "--format=%x1e%s%x1f%b", "--", spec], { allowFail: true, timeoutMs: 60000 });
  if (!log.ok) return out;
  const done = new Set<string>();
  for (const entry of log.stdout.split("\x1e")) {
    const [subject, body = ""] = entry.split("\x1f");
    const m = /^wiki: ([a-z-]+(?: conflict)?) (\S+)/.exec(subject ?? "");
    if (!m || done.has(m[2])) continue;
    const [, action, page] = m;
    if (action === "update" && /^section: /m.test(body)) out.set(page, (out.get(page) ?? 0) + 1);
    else if (action !== "update" || /^meta: .*\bsummary\b/m.test(body)) done.add(page);
  }
  return out;
}

/** Conflict files currently present in the working tree. */
export function listConflictFiles(cfg: WikiConfig): string[] {
  const out = git(cfg, ["ls-files", "--", "wiki"], { allowFail: true }).stdout.split("\n");
  const untracked = git(cfg, ["ls-files", "--others", "--exclude-standard", "--", "wiki"], { allowFail: true }).stdout.split("\n");
  return [...out, ...untracked].filter((f) => /\.conflict-[^./]+(\.[^./]+)?$/.test(f));
}
