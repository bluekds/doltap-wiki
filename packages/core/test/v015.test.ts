import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  WikiDb, audit, collectChecks, doctor, lintAll, patchMeta, patchSection, publishHostStats, readPage, readSyncState, renderAuditReport, reportDue, resolveConfig,
  syncAll, syncJobArgs, unpushed, upsertPage, verifyPage, windowsSyncScript, writeAuditReport, type WikiConfig,
} from "../src/index.js";
import { makeTwoMachines, sh } from "./helpers.js";

/** 0.15: what a month of running a two-machine wiki showed was missing. */
const howto = (n: string, related = "- [[howto/_index]]") => `## Prerequisites\n\n${n}\n\n## Steps\n\n1. y\n\n## Verification\n\nz\n\n## Pitfalls\n\n- w\n\n## Related\n\n${related}\n`;

let m: ReturnType<typeof makeTwoMachines>;
let A: WikiConfig;
let B: WikiConfig;
beforeEach(() => {
  m = makeTwoMachines();
  A = { ...resolveConfig({ root: m.a, agent: "test-a", session: "sess-a" }), hostname: "machine-a", autoPullMinutes: 0 };
  B = { ...resolveConfig({ root: m.b, agent: "test-b", session: "sess-b" }), hostname: "machine-b", autoPullMinutes: 0 };
});
afterEach(() => m.cleanup());

const add = (cfg: WikiConfig, id: string, body = howto(id)) => upsertPage(cfg, { id, title: id.split("/")[1], summary: `About ${id}.`, tags: ["wiki"], body, force: true });

function rejectPushes(message: string): void {
  const hook = join(m.bare, "hooks", "pre-receive");
  mkdirSync(join(m.bare, "hooks"), { recursive: true });
  writeFileSync(hook, `#!/bin/sh\necho '${message}' >&2\nexit 1\n`);
  chmodSync(hook, 0o755);
}

describe("a push the remote keeps refusing is visible", () => {
  it("sync records the error and since when, warns with the count, and doctor fails on it", async () => {
    rejectPushes("error: GH007: Your push would publish a private email address.");
    expect(add(A, "howto/stuck").sync.pushed).toBe(false);
    const st = readSyncState(A);
    expect(st.pushError).toMatch(/GH007/);
    expect(st.pushFailingSince).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const u = unpushed(A);
    expect(u.count).toBe(1);
    expect(u.error).toMatch(/GH007/);
    expect(u.oldest).toMatch(/^\d{4}-\d{2}-\d{2}/);

    const r = syncAll(A);
    expect(r.remoteError).toMatch(/GH007/);
    const warning = r.messages.find((x) => x.startsWith("WARNING: 1 commit(s) not pushed"));
    expect(warning).toBeDefined();
    expect(warning).toMatch(/noreply/); // GH007 names the fix
    // The first failure's timestamp is kept, not moved forward by each retry.
    expect(readSyncState(A).pushFailingSince).toBe(st.pushFailingSince);

    const d = await doctor(A, { services: false });
    const remote = d.checks.find((c) => c.name === "remote")!;
    expect(remote.status).toBe("fail");
    expect(remote.detail).toMatch(/1 commit\(s\) not pushed/);
    expect(remote.detail).toMatch(/GH007/);
    expect(remote.fix).toMatch(/noreply/);
  });

  it("a push that goes through clears the record", () => {
    rejectPushes("error: GH007: Your push would publish a private email address.");
    add(A, "howto/stuck");
    writeFileSync(join(m.bare, "hooks", "pre-receive"), "#!/bin/sh\nexit 0\n");
    const r = syncAll(A);
    expect(r.pushed).toBe(true);
    expect(r.messages.join(" ")).not.toMatch(/not pushed/);
    expect(readSyncState(A).pushError ?? null).toBeNull();
    expect(readSyncState(A).pushFailingSince ?? null).toBeNull();
    expect(unpushed(A)).toMatchObject({ count: 0, error: null });
  });
});

describe("verify needs to know who is verifying", () => {
  it("refuses to promote a draft without a session id, still allows a re-check", () => {
    add(A, "howto/one");
    const anon = { ...B, session: undefined };
    const r = verifyPage(anon, { id: "howto/one", evidence: "Followed on machine-b, build passed" });
    expect(r.refused).toMatch(/session/);
    expect(r.refused).toMatch(/DOLTAP_SESSION/);
    expect(readPage(B, "howto/one")!.meta.confidence).toBe("draft");
    expect(verifyPage(B, { id: "howto/one", evidence: "Followed on machine-b, build passed" }).refused).toBeUndefined();
    // "Checked again, still true" vouches for nothing new about authorship.
    expect(verifyPage(anon, { id: "howto/one", evidence: "Re-checked on machine-b, unchanged" }).refused).toBeUndefined();
  });
});

describe("audit finds what the weekly review looked for by hand", () => {
  it("lists drafts that were read often as verification candidates", () => {
    add(A, "howto/popular");
    add(A, "howto/quiet");
    const db = new WikiDb(A);
    try { for (let i = 0; i < 3; i++) db.logAccess("howto/popular"); } finally { db.close(); }
    const r = audit(A);
    expect(r.verifyCandidates.map((e) => e.id)).toEqual(["howto/popular"]);
    expect(renderAuditReport(r)).toMatch(/## Verification candidates \(1\)[\s\S]*`howto\/popular`/);
  });

  it("lists pages whose summary was left behind by section edits", () => {
    add(A, "howto/grown");
    add(A, "howto/kept");
    for (let i = 0; i < 5; i++) patchSection(A, { id: "howto/grown", section: "Pitfalls", content: `- pitfall ${i}`, mode: "append" });
    for (let i = 0; i < 5; i++) patchSection(A, { id: "howto/kept", section: "Pitfalls", content: `- pitfall ${i}`, mode: "append" });
    patchMeta(A, { id: "howto/kept", summary: "About howto/kept, with five pitfalls." });
    const r = audit(A);
    expect(r.staleSummaries).toEqual([{ id: "howto/grown", edits: 5 }]);
    expect(renderAuditReport(r)).toMatch(/## Summaries behind the page \(1\)[\s\S]*`howto\/grown` · 5 section edits/);
    // One more edit after the new summary does not bring the page back.
    patchSection(A, { id: "howto/kept", section: "Pitfalls", content: "- one more", mode: "append" });
    expect(audit(A).staleSummaries.map((s) => s.id)).toEqual(["howto/grown"]);
  });

  it("lists pages connected to the wiki only through a hub", () => {
    add(A, "howto/island");
    add(A, "howto/target");
    expect(add(A, "howto/linked", howto("linked", "- [[howto/target]]")).refused).toBeUndefined();
    const r = audit(A);
    expect(r.hubOnly).toContain("howto/island");
    expect(r.hubOnly).not.toContain("howto/linked");
    expect(r.hubOnly).not.toContain("howto/target"); // linked from a page
    expect(renderAuditReport(r)).toContain("## Linked only through a hub");
  });
});

describe("stats are published weekly by default", () => {
  it("a second publish within the week is skipped even when counts changed", () => {
    expect(A.statsHours).toBe(168);
    add(A, "howto/read-me");
    const db = new WikiDb(A);
    const report = { pulled: false, pushed: false, offline: false, conflicts: [], messages: [] };
    try {
      db.logAccess("howto/read-me");
      expect(publishHostStats(A, db, report)).toBe(true);
      db.logAccess("howto/read-me");
      expect(publishHostStats(A, db, report)).toBe(false);
      expect(publishHostStats({ ...A, statsHours: 0 }, db, report)).toBe(true);
    } finally { db.close(); }
  });
});

describe("the scheduled sync can write the weekly report", () => {
  it("a report is due when none exists or the newest is older than the interval", () => {
    expect(reportDue(A, 7)).toBe(true);
    writeAuditReport(A, audit(A), { checks: collectChecks(A) });
    expect(reportDue(A, 7)).toBe(false);
    expect(reportDue(A, 0)).toBe(false); // 0 = never
    // Machine B sees A's report after a pull and does not write a second one.
    syncAll(B);
    expect(reportDue(B, 7)).toBe(false);
    const dir = join(A.wikiDir, "_meta", "reports");
    const today = new Date().toISOString().slice(0, 10);
    sh(m.a, "git", ["mv", join(dir, `${today}.md`), join(dir, "2026-01-01.md")]);
    expect(reportDue(A, 7)).toBe(true);
  });

  it("the report carries lint and golden results", () => {
    writeFileSync(join(A.wikiDir, "_meta", "golden.json"), JSON.stringify([{ query: "obsidian conventions", expect: "reference/obsidian-conventions" }, { query: "obsidian conventions", expect: "howto/not-there" }]));
    const checks = collectChecks(A);
    expect(checks.golden).toMatchObject({ total: 2 });
    expect(checks.golden!.misses).toEqual([{ expect: "howto/not-there", rank: null }]);
    expect(checks.lint.errors).toBe(0);
    const md = renderAuditReport(audit(A), checks);
    expect(md).toMatch(/## Checks/);
    expect(md).toMatch(/lint: 0 error\(s\), \d+ warning\(s\)/);
    expect(md).toMatch(/golden: 1 of 2 first; misses: `howto\/not-there` \(not returned\)/);
    expect(md).not.toContain("obsidian conventions"); // query text stays out of the pushed report
  });

  it("the job command gets --report-every only when asked", () => {
    expect(syncJobArgs(A)).toEqual(["--root", A.root, "--agent", "scheduler", "sync"]);
    expect(syncJobArgs(A, 7)).toEqual(["--root", A.root, "--agent", "scheduler", "sync", "--report-every", "7"]);
    const w = windowsSyncScript(A, "C:\\npm\\main.js", "C:\\nodejs\\node.exe", 7);
    expect(w.content).toContain(" --agent scheduler sync --report-every 7 >> ");
    expect(windowsSyncScript(A, "C:\\npm\\main.js", "C:\\nodejs\\node.exe").content).toContain(" --agent scheduler sync >> ");
  });
});

describe("a section edit points the writer back at the rest of the page", () => {
  it("returns the summary and headings, and calls out a summary left behind", () => {
    add(A, "howto/service");
    const first = patchSection(A, { id: "howto/service", section: "Pitfalls", content: "- now deployed", mode: "append" });
    expect(first.review).toMatchObject({ summary: "About howto/service.", editsSinceSummary: 1 });
    expect(first.review!.sections).toEqual(["Prerequisites", "Steps", "Verification", "Pitfalls", "Related"]);
    expect(first.review!.note).toMatch(/You changed "Pitfalls" only/);
    expect(first.review!.note).toMatch(/Prerequisites, Steps, Verification, Related/);
    expect(first.review!.note).not.toMatch(/rewrite it now/);
    patchSection(A, { id: "howto/service", section: "Steps", content: "1. deploy", mode: "append" });
    const third = patchSection(A, { id: "howto/service", section: "Steps", content: "2. check", mode: "append" });
    expect(third.review!.editsSinceSummary).toBe(3);
    expect(third.review!.note).toMatch(/has not changed in 3 section edits: rewrite it now/);
    patchMeta(A, { id: "howto/service", summary: "Deploy and check the service." });
    const after = patchSection(A, { id: "howto/service", section: "Steps", content: "3. done", mode: "append" });
    expect(after.review).toMatchObject({ summary: "Deploy and check the service.", editsSinceSummary: 1 });
  });
});

describe("small gaps", () => {
  const korean = "\n\nThe installer shows `다음` then `설치` then `마침` and a box titled 폴더가 존재합니다 with 예 and 아니요 buttons, then 설치 취소.\n";
  it("a page can switch off the language warning for itself, and nothing that is an error", () => {
    add(A, "howto/labels", howto("labels") + korean);
    expect(lintAll(A, ["howto/labels"]).map((i) => i.rule)).toContain("language");
    expect(patchMeta(A, { id: "howto/labels", lintIgnore: ["language"] }).refused).toBeUndefined();
    expect(readPage(A, "howto/labels")!.meta.lint_ignore).toEqual(["language"]);
    expect(lintAll(A, ["howto/labels"]).map((i) => i.rule)).not.toContain("language");
    // Only a fixed list of warnings can be ignored.
    expect(() => patchMeta(A, { id: "howto/labels", lintIgnore: ["secret"] })).toThrow(/cannot be ignored/);
    const p = join(m.a, "wiki/howto/labels.md");
    writeFileSync(p, readFileSync(p, "utf8").replace("lint_ignore:\n  - language", "lint_ignore:\n  - language\n  - link-broken").replace("[[howto/_index]]", "[[howto/nowhere]]"));
    const rules = lintAll(A, ["howto/labels"]).map((i) => i.rule);
    expect(rules).toContain("link-broken");
    expect(rules).toContain("lint-ignore-invalid");
    // An empty list removes the key.
    sh(m.a, "git", ["checkout", "--", "wiki/howto/labels.md"]);
    patchMeta(A, { id: "howto/labels", lintIgnore: [] });
    expect(readPage(A, "howto/labels")!.meta.lint_ignore).toBeUndefined();
  });

  it("meta can take a tag off a page, but not the last one", () => {
    upsertPage(A, { id: "howto/tagged", title: "Tagged", summary: "Tagged page.", tags: ["wiki", "git"], body: howto("t"), force: true });
    expect(patchMeta(A, { id: "howto/tagged", removeTags: ["git"] }).refused).toBeUndefined();
    expect(readPage(A, "howto/tagged")!.meta.tags).toEqual(["wiki"]);
    expect(() => patchMeta(A, { id: "howto/tagged", removeTags: ["git"] })).toThrow(/does not have tag/);
    expect(() => patchMeta(A, { id: "howto/tagged", removeTags: ["wiki"] })).toThrow(/last tag/);
    expect(sh(m.a, "git", ["log", "-1", "--format=%b"])).toContain("meta: removeTags");
  });
});
