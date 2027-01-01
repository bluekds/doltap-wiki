import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTwoMachines } from "../../core/test/helpers.js";

/** 0.15.0: a refused push is loud, a section edit returns what to re-read, meta removes tags, sync can write the report. */
const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const run = (args: string[], input?: string) => {
  const env = { ...process.env, DOLTAP_AUTO_PULL_MINUTES: "0" } as Record<string, string | undefined>;
  delete env.DOLTAP_NO_SYNC; delete env.CLAUDE_CODE_SESSION_ID; delete env.DOLTAP_SESSION;
  const r = spawnSync(process.execPath, ["--import", "tsx", MAIN, ...args], { cwd: REPO, encoding: "utf8", input, env });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
const body = "## Prerequisites\n\nx\n\n## Steps\n\n1. y\n\n## Verification\n\nz\n\n## Pitfalls\n\n- w\n\n## Related\n\n- [[howto/_index]]\n";

let m: ReturnType<typeof makeTwoMachines>;
beforeEach(() => { m = makeTwoMachines(); });
afterEach(() => m.cleanup());

const add = (id: string, tags = "wiki") => run(["--root", m.a, "--session", "author", "add", id, "--title", "T", "--summary", "A page.", "--tags", tags, "--stdin", "--force"], body);

describe("doltap 0.15 CLI", () => {
  it("sync exits 1 and schedule status warns while the remote refuses the push", () => {
    const hook = join(m.bare, "hooks", "pre-receive");
    mkdirSync(join(m.bare, "hooks"), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\necho 'error: GH007: Your push would publish a private email address.' >&2\nexit 1\n");
    chmodSync(hook, 0o755);
    expect(add("howto/stuck").status).toBe(0);
    const s = run(["--root", m.a, "sync"]);
    expect(s.status).toBe(1);
    expect(s.out).toMatch(/note: WARNING: 1 commit\(s\) not pushed since \d{4}-\d{2}-\d{2}: .*GH007.*noreply/);
    const st = run(["--root", m.a, "schedule", "status"]);
    expect(st.out).toMatch(/WARNING: 1 commit\(s\) not pushed/);
    writeFileSync(hook, "#!/bin/sh\nexit 0\n");
    const ok = run(["--root", m.a, "sync"]);
    expect(ok.status).toBe(0);
    expect(ok.out).toContain("pushed: true");
    expect(run(["--root", m.a, "schedule", "status"]).out).not.toContain("WARNING");
  });

  it("patch prints the summary and the review note; verify without a session is refused", () => {
    add("howto/one");
    const p = run(["--root", m.a, "--session", "author", "patch", "howto/one", "-s", "Pitfalls", "--append", "--content", "- another"]);
    expect(p.out).toContain("summary: A page.");
    expect(p.out).toMatch(/review: You changed "Pitfalls" only/);
    const anon = run(["--root", m.b, "verify", "howto/one", "--evidence", "Followed on b, worked"]);
    expect(anon.status).toBe(2);
    expect(anon.out).toMatch(/refused: .*DOLTAP_SESSION/);
    expect(run(["--root", m.b, "--session", "reader", "verify", "howto/one", "--evidence", "Followed on b, worked"]).status).toBe(0);
  });

  it("meta removes a tag and sets lint_ignore; tags add names the groups", () => {
    add("howto/tagged", "wiki,git");
    expect(run(["--root", m.a, "meta", "howto/tagged", "--remove-tag", "git", "--lint-ignore", "language"]).status).toBe(0);
    const got = run(["--root", m.a, "--json", "get", "howto/tagged"]);
    expect(got.out).toContain('"lint_ignore"');
    expect(got.out).not.toMatch(/"tags":\s*\[\s*"wiki",\s*"git"/);
    const bad = run(["--root", m.a, "meta", "howto/tagged", "--lint-ignore", "secret"]);
    expect(bad.status).toBe(1);
    expect(bad.err).toMatch(/cannot be ignored/);
    const t = run(["--root", m.a, "tags", "add", "brand-new", "A", "new", "tag"]);
    expect(t.out).toMatch(/went under "other"; groups: /);
  });

  it("sync --report-every writes the report once, with the checks section", () => {
    const first = run(["--root", m.a, "sync", "--report-every", "7"]);
    expect(first.status).toBe(0);
    expect(first.out).toMatch(/note: audit report written to wiki[\\/]_meta[\\/]reports[\\/]\d{4}-\d{2}-\d{2}\.md/);
    expect(run(["--root", m.a, "sync", "--report-every", "7"]).out).not.toContain("audit report written");
    // The other machine pulls it and does not write its own.
    expect(run(["--root", m.b, "sync", "--report-every", "7"]).out).not.toContain("audit report written");
    expect(run(["--root", m.b, "--json", "audit"]).out).toContain('"verifyCandidates"');
  });
});
