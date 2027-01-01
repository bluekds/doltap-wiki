import { maskToken } from "./mask.js";
import { Command } from "commander";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ALL_CLIENTS, FILE_CLIENTS, genericSnippets, register, registrations, unregister, type FileClient } from "./integrations.js";
import { windowsSchedulerEntry } from "./entry.js";

/** Read at runtime so `--version` always matches the installed package. */
const PKG_VERSION: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
import {
  addTag,
  assertClientName,
  CATEGORIES,
  CONFIDENCE,
  conflictCopiesOf,
  deprecatePage,
  get,
  removeTag,
  resolveConflict,
  verifyPage,
  getTemplate,
  lintAll,
  list,
  listConflictFiles,
  loadTags,
  patchMeta,
  patchSection,
  protocolText,
  syncAll,
  readIndexMd,
  refreshHubs,
  related,
  resolveConfig,
  search,
  upsertPage,
  WikiDb,
  withWriteLock,
  writeIndexMd,
  addAsset,
  audit,
  listAssets,
  writeAuditReport,
  collectChecks,
  reportDue,
  unpushed,
  unpushedWarning,
  isCategoryHub,
  installSchedule,
  installHttpService,
  httpServiceStatus,
  uninstallHttpService,
  publishHostStats,
  scheduleStatus,
  uninstallSchedule,
  type ConfigOverrides,
  type LintIssue,
  type SyncReport,
  type WikiConfig,
  scaffoldWiki,
  applyUpgrade,
  doctor,
  pageHistory,
  planUpgrade,
  rotateLogs,
  type DoctorCheck,
  runGolden,
  readCalls,
  summarizeCalls,
  callLogPath,
} from "@bluekds/doltap-core";

const program = new Command();
program
  .name("doltap")
  .description("Doltap: shared knowledge base for AI agents")
  .version(PKG_VERSION)
  .option("--root <path>", "wiki repository root (default: $DOLTAP_ROOT, nearest ancestor, or ~/.doltap)")
  .option("--agent <name>", "client identity for commit messages (default: $DOLTAP_AGENT or cli)")
  .option("--session <id>", "session id for commit messages")
  .option("--no-sync", "do not pull/push (local only)")
  .option("--json", "machine-readable output");

interface GlobalOpts {
  root?: string;
  agent?: string;
  session?: string;
  sync: boolean;
  json?: boolean;
}

function cfgFrom(): { cfg: WikiConfig; json: boolean } {
  const g = program.opts<GlobalOpts>();
  // Only an explicit --no-sync overrides $DOLTAP_NO_SYNC; commander defaults `sync` to true.
  const o: ConfigOverrides = { root: g.root, agent: g.agent, session: g.session, noSync: g.sync === false ? true : undefined };
  return { cfg: resolveConfig(o), json: !!g.json };
}

function out(json: boolean, data: unknown, human: () => void): void {
  if (json) process.stdout.write(JSON.stringify(data, null, 2) + "\n");
  else human();
}

function syncNotes(sync: SyncReport): string[] {
  const notes = [...sync.messages];
  if (sync.conflicts.length) notes.push(`CONFLICTS saved: ${sync.conflicts.join(", ")}`);
  return notes;
}

function printChecks(checks: DoctorCheck[], quiet: boolean): void {
  for (const c of checks) {
    if (quiet && (c.status === "ok" || c.status === "skip")) continue;
    console.log(`${c.status.padEnd(4)} ${c.name.padEnd(16)} ${c.detail}`);
    if (c.fix && c.status !== "ok") console.log(`${"".padEnd(21)}-> ${c.fix}`);
  }
}

function printIssues(issues: LintIssue[]): void {
  for (const i of issues) console.log(`${i.level === "error" ? "ERROR" : "warn "} ${i.id}: [${i.rule}] ${i.message}`);
}

function readContent(opts: { content?: string; file?: string; stdin?: boolean }): string {
  if (opts.content !== undefined) return opts.content;
  if (opts.file) return readFileSync(resolve(opts.file), "utf8");
  if (opts.stdin || !process.stdin.isTTY) return readFileSync(0, "utf8");
  throw new Error("provide --content, --file, or pipe content on stdin");
}

function fail(e: unknown): never {
  // A failing child process (claude mcp add …) reports its whole command line; never let the token through.
  const msg = maskToken(e instanceof Error ? e.message : String(e));
  if (program.opts<GlobalOpts>().json) process.stdout.write(JSON.stringify({ error: msg }) + "\n");
  else console.error(`error: ${msg}`);
  process.exit(1);
}

// ---------------------------------------------------------------- init
program
  .command("init")
  .description("set up a wiki on this machine: clone an existing wiki repository (--repo) or create a new one (--new)")
  .option("--repo <url>", "git URL of an existing wiki repository to clone")
  .option("--new", "create a new wiki (protocol, templates, hubs, Obsidian config) and git init it")
  .option("--remote <url>", "with --new: add this empty repository as origin and push")
  .option("--dir <path>", "where to clone or create (default: ~/.doltap)")
  .option("--force", "with --new: set up inside a directory that already has files (its .gitignore is merged, only the skeleton is committed)")
  .action((o: { repo?: string; new?: boolean; remote?: string; dir?: string; force?: boolean }) => {
    try {
      const dir = resolve(o.dir ?? join(homedir(), ".doltap"));
      if (o.new) {
        const r = scaffoldWiki(dir, { remote: o.remote, force: o.force });
        console.log(`created wiki at ${r.dir} (${r.files} files, 1 commit${r.pushed ? ", pushed" : ""})`);
        for (const n of r.notes) console.log(`note: ${n}`);
      } else if (!existsSync(join(dir, "wiki", "_meta", "PROTOCOL.md"))) {
        if (!o.repo) throw new Error(`no wiki at ${dir}; pass --repo <git-url> to clone one or --new to create one`);
        mkdirSync(resolve(dir, ".."), { recursive: true });
        console.log(`cloning ${o.repo} -> ${dir}`);
        execFileSync("git", ["clone", "--quiet", "--", o.repo, dir], { stdio: "inherit" });
      } else console.log(`existing wiki at ${dir}`);
      const cfg = resolveConfig({ root: dir, noSync: true });
      const db = new WikiDb(cfg);
      const r = db.reindex(true);
      db.close();
      writeIndexMd(cfg);
      console.log(`indexed ${r.total} pages`);
      console.log(`\nnext: export DOLTAP_ROOT=${dir}  (or keep the default ~/.doltap)`);
    } catch (e) { fail(e); }
  });

// ---------------------------------------------------------------- search
program
  .command("search <query...>")
  .description("full-text search (title/summary/tags weighted above body)")
  .option("-c, --category <cat>", `one of ${CATEGORIES.join("|")}`)
  .option("-t, --tag <tag>")
  .option("--confidence <level>", CONFIDENCE.join("|"))
  .option("-n, --limit <n>", "max results", "10")
  .option("--include-deprecated")
  .option("--include-hubs", "also return Home and <category>/_index pages")
  .action((q: string[], o: { category?: string; tag?: string; confidence?: string; limit: string; includeDeprecated?: boolean; includeHubs?: boolean }) => {
    try {
      const { cfg, json } = cfgFrom();
      const { hits, sync } = search(cfg, q.join(" "), { ...o, limit: Number(o.limit) });
      out(json, { hits, sync }, () => {
        if (!hits.length) console.log("no results");
        for (const h of hits) {
          console.log(`${h.id}  [${h.confidence}]  ${h.tags.join(",")}${h.unmatched.length ? `  (coverage ${Math.round(h.coverage * 100)}%, missing: ${h.unmatched.join(", ")})` : ""}`);
          console.log(`    ${h.summary}`);
          if (h.snippet && !h.summary.includes(h.snippet.replace(/[\[\]]/g, ""))) console.log(`    ${h.snippet.replace(/\n/g, " ").trim()}`); // the index marks a cut with its own " … "
        }
        for (const n of syncNotes(sync)) console.error(`note: ${n}`);
      });
    } catch (e) { fail(e); }
  });

// ---------------------------------------------------------------- get
program
  .command("get <id>")
  .description("print a page (or one section) by id, e.g. howto/deploy-pypi")
  .option("-s, --section <heading>", "only this ## section")
  .option("--meta", "include frontmatter in human output")
  .action((id: string, o: { section?: string; meta?: boolean }) => {
    try {
      const { cfg, json } = cfgFrom();
      const { result, sync } = get(cfg, id, o.section);
      if (!result) throw new Error(`page not found: ${id}`);
      const { page, text, backlinks } = result;
      out(json, { id, rev: page.rev, meta: page.meta, section: o.section ?? null, text, links: page.links, backlinks, sections: page.sections.map((s) => s.heading), sync }, () => {
        if (o.meta || !o.section) {
          console.log(`# ${page.meta.title}`);
          console.log(`id: ${id} | confidence: ${page.meta.confidence} | tags: ${page.meta.tags.join(", ")} | updated: ${page.meta.updated} | rev: ${page.rev}`);
          console.log(`summary: ${page.meta.summary}\n`);
        }
        console.log(text);
        if (!o.section && backlinks.length) console.log(`\nbacklinks: ${backlinks.join(", ")}`);
      });
    } catch (e) { fail(e); }
  });

// ---------------------------------------------------------------- list
program
  .command("list")
  .description("list pages")
  .option("-c, --category <cat>")
  .option("-t, --tag <tag>")
  .option("--confidence <level>")
  .option("--include-deprecated")
  .action((o: { category?: string; tag?: string; confidence?: string; includeDeprecated?: boolean }) => {
    try {
      const { cfg, json } = cfgFrom();
      const { rows, sync } = list(cfg, o);
      const pages = rows.filter((r) => !isCategoryHub(r.id));
      out(json, { pages, sync }, () => {
        for (const r of pages) console.log(`${r.id.padEnd(44)} [${r.confidence}] ${r.summary}`);
      });
    } catch (e) { fail(e); }
  });

// ---------------------------------------------------------------- index / protocol / template / tags
program.command("index").description("print the generated one-line-per-page index").action(() => {
  try { const { cfg } = cfgFrom(); writeIndexMd(cfg); process.stdout.write(readIndexMd(cfg)); } catch (e) { fail(e); }
});
program.command("protocol").description("print _meta/PROTOCOL.md").action(() => {
  try { process.stdout.write(protocolText(cfgFrom().cfg)); } catch (e) { fail(e); }
});
program.command("template <category>").description("print the page template for a category with today's date filled in").action((c: string) => {
  try { process.stdout.write(getTemplate(cfgFrom().cfg, c)); } catch (e) { fail(e); }
});
const tagsCmd = program.command("tags").description("tag vocabulary: list (default), add, remove");
const listTags = () => {
  try {
    const { cfg, json } = cfgFrom();
    const tags = loadTags(cfg);
    out(json, tags, () => { for (const t of tags) console.log(`${t.tag.padEnd(14)} ${t.group.padEnd(9)} ${t.description}`); });
  } catch (e) { fail(e); }
};
tagsCmd.action(listTags);
tagsCmd.command("list").description("print the tag vocabulary with descriptions and usage counts").action(listTags);
tagsCmd.command("add <tag> <description...>").description("add a tag to _meta/tags.yaml and commit").option("--group <group>", "group heading (default other)").action((tag: string, description: string[], o: { group?: string }) => {
  try {
    const { cfg, json } = cfgFrom();
    const r = addTag(cfg, { tag, description: description.join(" "), group: o.group });
    const groups = [...new Set(loadTags(cfg).map((t) => t.group))];
    out(json, { ...r, groups }, () => {
      console.log(`added tag ${r.tag} (${r.group})`);
      if (!o.group) console.log(`note: no --group given, so it went under "other"; groups: ${groups.join(", ")} (to move it: doltap tags remove ${r.tag}, then add it again with --group)`);
      for (const n of syncNotes(r.sync)) console.log(`note: ${n}`);
    });
  } catch (e) { fail(e); }
});
tagsCmd.command("remove <tag>").description("remove a tag that no page uses").action((tag: string) => {
  try {
    const { cfg, json } = cfgFrom();
    const usedBy = list(cfg, { includeDeprecated: true, tag }).rows.map((r) => r.id);
    const r = removeTag(cfg, tag, usedBy);
    out(json, r, () => { console.log(`removed tag ${r.tag}`); for (const n of syncNotes(r.sync)) console.log(`note: ${n}`); });
  } catch (e) { fail(e); }
});

// ---------------------------------------------------------------- add
program
  .command("add <id>")
  .description("create a page (id = <category>/<slug>). Body from --file/--stdin or the template.")
  .requiredOption("--title <text>")
  .requiredOption("--summary <text>", "1-2 sentences, max 200 chars")
  .option("--tags <list>", "comma-separated, must exist in _meta/tags.yaml")
  .option("--aliases <list>", "comma-separated other names for the subject; searched like the title")
  .option("--sources <list>", "comma-separated URLs/ids")
  .option("-f, --file <path>", "markdown body file")
  .option("--stdin", "read body from stdin")
  .option("--force", "create even if similar pages exist")
  .option("--replace", "overwrite an existing page (otherwise an existing id is refused; use patch/meta to edit)")
  .option("--review-by <days|date>", "when to re-check the page against its sources (howto/reference pages that depend on versions or external services)")
  .option("--base-rev <rev>", "rev shown by `doltap get`; refused if the page changed since")
  .action((id: string, o: { title: string; summary: string; tags?: string; aliases?: string; sources?: string; file?: string; stdin?: boolean; force?: boolean; replace?: boolean; reviewBy?: string; baseRev?: string }) => {
    try {
      const { cfg, json } = cfgFrom();
      const body = o.file || o.stdin ? readContent(o) : undefined;
      const r = upsertPage(cfg, {
        id, title: o.title, summary: o.summary, body, force: o.force, replace: o.replace, reviewBy: o.reviewBy, baseRev: o.baseRev,
        tags: o.tags ? o.tags.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
        aliases: o.aliases !== undefined ? o.aliases.split(",") : undefined,
        sources: o.sources ? o.sources.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
      });
      out(json, r, () => {
        if (r.refused) {
          console.log(`refused: ${r.refused}`);
          printIssues(r.issues);
          for (const s of r.similar ?? []) console.log(`  similar: ${s.id} — ${s.summary}`);
          return;
        }
        console.log(`${r.created ? "created" : "updated"} ${r.id} (${r.path})`);
        printIssues(r.issues);
        for (const n of syncNotes(r.sync)) console.log(`note: ${n}`);
      });
      if (r.refused) process.exitCode = 2;
    } catch (e) { fail(e); }
  });

// ---------------------------------------------------------------- patch
program
  .command("patch <id>")
  .description("replace or append one ## section of a page")
  .requiredOption("-s, --section <heading>")
  .option("--content <text>")
  .option("-f, --file <path>")
  .option("--stdin")
  .option("--append", "append to the section instead of replacing")
  .option("--no-touch", "do not bump the updated date (typo fixes)")
  .option("--create", "add the section when the heading does not exist")
  .option("--base-rev <rev>", "rev shown by `doltap get`; refused if the page changed since")
  .action((id: string, o: { section: string; content?: string; file?: string; stdin?: boolean; append?: boolean; touch: boolean; create?: boolean; baseRev?: string }) => {
    try {
      const { cfg, json } = cfgFrom();
      const r = patchSection(cfg, { id, section: o.section, content: readContent(o), mode: o.append ? "append" : "replace", touch: o.touch, create: o.create, baseRev: o.baseRev });
      out(json, r, () => {
        if (r.refused) { console.log(`refused: ${r.refused}`); printIssues(r.issues); return; }
        console.log(`updated ${r.id} ## ${o.section}`);
        printIssues(r.issues);
        for (const n of syncNotes(r.sync)) console.log(`note: ${n}`);
        if (r.review) { console.log(`summary: ${r.review.summary}`); console.log(`review: ${r.review.note}`); }
      });
      if (r.refused) process.exitCode = 2;
    } catch (e) { fail(e); }
  });

// ---------------------------------------------------------------- meta (promote / deprecate / retag)
program
  .command("meta <id>")
  .description("update frontmatter: --add-source, --add-tag, --remove-tag, --title, --summary (promote with `doltap verify`, deprecate with `doltap deprecate`)")
  .option("--confidence <level>", "draft (demote); verified needs `doltap verify`, deprecated needs `doltap deprecate`")
  .option("--add-source <s>", "repeatable", (v: string, acc: string[]) => [...acc, v], [] as string[])
  .option("--add-tag <t>", "repeatable", (v: string, acc: string[]) => [...acc, v], [] as string[])
  .option("--remove-tag <t>", "repeatable; a page keeps at least one tag", (v: string, acc: string[]) => [...acc, v], [] as string[])
  .option("--aliases <list>", "replace the aliases (comma-separated); \"\" removes them")
  .option("--lint-ignore <rules>", "warnings this page switches off for itself (comma-separated: language, section-empty, asset-too-large, asset-type); \"\" clears")
  .option("--title <text>")
  .option("--summary <text>")
  .option("--review-by <days|date|none>", "when to re-check the page against its sources (howto/reference); none clears it")
  .option("--base-rev <rev>", "rev shown by `doltap get`; refused if the page changed since")
  .action((id: string, o: { confidence?: string; addSource: string[]; addTag: string[]; removeTag: string[]; lintIgnore?: string; aliases?: string; title?: string; summary?: string; reviewBy?: string; baseRev?: string }) => {
    try {
      const { cfg, json } = cfgFrom();
      const r = patchMeta(cfg, { id, confidence: o.confidence, addSources: o.addSource, addTags: o.addTag, removeTags: o.removeTag, lintIgnore: o.lintIgnore !== undefined ? o.lintIgnore.split(",") : undefined, aliases: o.aliases !== undefined ? o.aliases.split(",") : undefined, title: o.title, summary: o.summary, reviewBy: o.reviewBy, baseRev: o.baseRev });
      out(json, r, () => {
        if (r.refused) { console.log(`refused: ${r.refused}`); printIssues(r.issues); return; }
        console.log(`updated ${r.id} frontmatter`);
        printIssues(r.issues);
        for (const n of syncNotes(r.sync)) console.log(`note: ${n}`);
      });
      if (r.refused) process.exitCode = 2;
    } catch (e) { fail(e); }
  });

// ---------------------------------------------------------------- verify / deprecate / resolve
program
  .command("verify <id>")
  .description("promote draft -> verified with evidence (the session that created the page cannot verify it); on a verified page, record a re-check: verified_on and review_by move, the body and updated do not")
  .requiredOption("--evidence <text>", "what you did, where, and what confirmed it; appended to sources")
  .option("--review-by <days|date|none>", "next re-check deadline; on a re-check without it the previous interval is kept")
  .option("--base-rev <rev>")
  .action((id: string, o: { evidence: string; reviewBy?: string; baseRev?: string }) => {
    try {
      const { cfg, json } = cfgFrom();
      const r = verifyPage(cfg, { id, evidence: o.evidence, reviewBy: o.reviewBy, baseRev: o.baseRev });
      out(json, r, () => {
        if (r.refused) { console.log(`refused: ${r.refused}`); printIssues(r.issues); return; }
        console.log(`verified ${r.id}`);
        printIssues(r.issues);
        for (const n of syncNotes(r.sync)) console.log(`note: ${n}`);
      });
      if (r.refused) process.exitCode = 2;
    } catch (e) { fail(e); }
  });
program
  .command("deprecate <id>")
  .description("mark a page deprecated and point to its replacement (sets replaced_by, adds a banner, updates the hub)")
  .requiredOption("--replaced-by <id>", "the page to use instead (must exist)")
  .option("--reason <text>")
  .option("--base-rev <rev>")
  .action((id: string, o: { replacedBy: string; reason?: string; baseRev?: string }) => {
    try {
      const { cfg, json } = cfgFrom();
      const r = deprecatePage(cfg, { id, replacedBy: o.replacedBy, reason: o.reason, baseRev: o.baseRev });
      out(json, r, () => {
        if (r.refused) { console.log(`refused: ${r.refused}`); printIssues(r.issues); return; }
        console.log(`deprecated ${r.id} -> ${o.replacedBy}`);
        printIssues(r.issues);
        for (const n of syncNotes(r.sync)) console.log(`note: ${n}`);
      });
      if (r.refused) process.exitCode = 2;
    } catch (e) { fail(e); }
  });
program
  .command("resolve <id>")
  .description("finish a conflict: write the merged body (--file/--stdin) or keep the conflict copy (--take conflict), delete the copies, commit")
  .option("-f, --file <path>", "merged body file")
  .option("--stdin")
  .option("--take <which>", "conflict: use the conflict copy's body as is")
  .option("--base-rev <rev>", "rev shown by `doltap get`; refused if the page changed since")
  .action((id: string, o: { file?: string; stdin?: boolean; take?: string; baseRev?: string }) => {
    try {
      const { cfg, json } = cfgFrom();
      if (!o.take) {
        const copies = conflictCopiesOf(cfg, id);
        if (!copies.length) throw new Error(`no conflict copy for ${id}`);
      }
      const r = resolveConflict(cfg, { id, body: o.take ? undefined : readContent(o), take: o.take === "conflict" ? "conflict" : undefined, baseRev: o.baseRev });
      out(json, r, () => {
        if (r.refused) { console.log(`refused: ${r.refused}`); printIssues(r.issues); return; }
        console.log(`resolved ${r.id}`);
        printIssues(r.issues);
        for (const n of syncNotes(r.sync)) console.log(`note: ${n}`);
      });
      if (r.refused) process.exitCode = 2;
    } catch (e) { fail(e); }
  });

// ---------------------------------------------------------------- related
program.command("history <id>").description("commits that changed a page, newest first (who, when, which action, note)").option("-n, --limit <n>", "entries", "20").action((id: string, o: { limit: string }) => {
  try {
    const { cfg, json } = cfgFrom();
    const entries = pageHistory(cfg, id, Number(o.limit));
    if (!entries.length) throw new Error(`no history for ${id} (unknown page or not committed yet)`);
    out(json, { id, entries }, () => {
      for (const e of entries) {
        console.log(`${e.rev}  ${e.date.slice(0, 16).replace("T", " ")}  ${e.action.padEnd(16)} ${[e.agent, e.host, e.session ? `session ${e.session}` : ""].filter(Boolean).join(" @ ")}`);
        if (e.note) console.log(`    ${e.note.replace(/\n/g, "\n    ")}`);
      }
    });
  } catch (e) { fail(e); }
});

program.command("related <id>").description("outlinks, backlinks, and pages sharing tags").action((id: string) => {
  try {
    const { cfg, json } = cfgFrom();
    const { result } = related(cfg, id);
    out(json, result, () => {
      const show = (label: string, rows: { id: string; summary: string }[]) => {
        console.log(`${label}:`);
        if (!rows.length) console.log("  (none)");
        for (const r of rows) console.log(`  ${r.id} — ${r.summary}`);
      };
      show("outlinks", result.outlinks); show("backlinks", result.backlinks); show("shared tags", result.sharedTags);
    });
  } catch (e) { fail(e); }
});

// ---------------------------------------------------------------- lint
program.command("lint [ids...]").description("validate pages (exit 1 on errors)").action((ids: string[]) => {
  try {
    const { cfg, json } = cfgFrom();
    const issues = lintAll(cfg, ids.length ? ids : undefined);
    const errors = issues.filter((i) => i.level === "error").length;
    out(json, { issues, errors, warnings: issues.length - errors }, () => {
      printIssues(issues);
      console.log(`${errors} error(s), ${issues.length - errors} warning(s)`);
    });
    if (errors) process.exitCode = 1;
  } catch (e) { fail(e); }
});

// ---------------------------------------------------------------- sync / reindex
program.command("sync").description("pull, push pending commits, reindex, refresh hub lists, report conflict files and broken pages (exit 1 when the remote refuses the push)").option("--report-every <days>", "also write the audit report (audit, lint, golden) when the newest one in wiki/_meta/reports is this old; `doltap schedule install --report-every` sets it for the scheduled job").action((o: { reportEvery?: string }) => {
  try {
    const { cfg, json } = cfgFrom();
    const rotated = rotateLogs(cfg);
    const { report, hubs, r, published } = withWriteLock(cfg, () => {
      const report = syncAll(cfg);
      const hubs = refreshHubs(cfg, report);
      const db = new WikiDb(cfg);
      try {
        const r = db.reindex();
        return { report, hubs, r, published: publishHostStats(cfg, db, report) };
      } finally { db.close(); }
    });
    writeIndexMd(cfg);
    // The weekly report, written by whichever scheduled host gets there first; a report that fails must not fail the sync.
    let reportFile: string | null = null;
    const every = Number(o.reportEvery ?? 0);
    if (every > 0 && !cfg.noSync && !report.offline && !report.remoteError && reportDue(cfg, every)) {
      try { reportFile = writeAuditReport(cfg, audit(cfg), { checks: collectChecks(cfg) }).file; } catch (e) { report.messages.push(`audit report not written: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`); }
    }
    const conflicts = listConflictFiles(cfg);
    if (report.remoteError) process.exitCode = 1;
    out(json, { ...report, reportFile, reindexed: r.indexed, removed: r.removed, total: r.total, hubListsRefreshed: hubs, brokenPages: r.broken, statsPublished: published, conflictFiles: conflicts, logsRotated: rotated }, () => {
      console.log(`pulled: ${report.pulled} pushed: ${report.pushed} offline: ${report.offline} | pages: ${r.total} (reindexed ${r.indexed}, removed ${r.removed})${hubs.length ? ` | hub lists refreshed: ${hubs.join(", ")}` : ""}${published ? " | stats published" : ""}`);
      for (const n of syncNotes(report)) console.log(`note: ${n}`);
      if (reportFile) console.log(`note: audit report written to ${reportFile}`);
      if (rotated.length) console.log(`note: rotated logs ${rotated.join(", ")}`);
      for (const b of r.broken) console.log(`BROKEN ${b.relPath}: ${b.error}`);
      if (conflicts.length) console.log(`conflict files needing manual merge:\n  ${conflicts.join("\n  ")}`);
    });
  } catch (e) { fail(e); }
});
program.command("reindex").description("rebuild the local search index and _meta/index.md").option("--full").action((o: { full?: boolean }) => {
  try {
    const { cfg, json } = cfgFrom();
    const db = new WikiDb(cfg);
    const r = db.reindex(!!o.full);
    db.close();
    const p = writeIndexMd(cfg);
    out(json, { ...r, pages: undefined, indexMd: p }, () => {
      console.log(`indexed ${r.indexed}/${r.total} pages, removed ${r.removed}; wrote ${p}`);
      for (const b of r.broken) console.log(`BROKEN ${b.relPath}: ${b.error}`);
    });
  } catch (e) { fail(e); }
});

// ---------------------------------------------------------------- assets
const assetsCmd = program.command("assets").description("attachments under wiki/_assets/<page id>/: list (default), add");
const listAssetsAction = () => {
  try {
    const { cfg, json } = cfgFrom();
    const all = listAssets(cfg);
    out(json, all, () => {
      if (!all.length) { console.log("no attachments (wiki/_assets is empty)"); return; }
      for (const a of all) console.log(`${a.path.padEnd(48)} ${String(a.bytes).padStart(9)} B  ${a.referencedBy.length ? `<- ${a.referencedBy.join(", ")}` : "(orphan: no page links it)"}`);
    });
  } catch (e) { fail(e); }
};
assetsCmd.action(listAssetsAction);
assetsCmd.command("list").description("list attachments with the pages that link them (orphans flagged)").action(listAssetsAction);
assetsCmd
  .command("add <id> <file>")
  .description("copy a file into wiki/_assets/<id>/, commit it, and print the markdown link to paste into the page")
  .option("--force", "allow a file over the size cap or of an unlisted type")
  .action((id: string, file: string, o: { force?: boolean }) => {
    try {
      const { cfg, json } = cfgFrom();
      const r = addAsset(cfg, { id, file: resolve(file), force: o.force });
      out(json, r, () => {
        console.log(`added wiki/_assets/${r.path} (${r.bytes} B)${r.sync.messages.length ? `  ${r.sync.messages.join("; ")}` : ""}`);
        console.log(`paste into ${id}:  ${r.link}`);
      });
    } catch (e) { fail(e); }
  });

// ---------------------------------------------------------------- audit
program
  .command("audit")
  .description("report unreviewed, unreferenced, lingering-draft, often-read draft, stale-summary, hub-only, orphan and deprecated-but-linked pages (uses stats from all hosts); decisions/ and projects/ never age")
  .option("--unreferenced-days <n>", "no reads within N days (howto, patterns, reference)", "90")
  .option("--review-days <n>", "override the per-category review window for pages without review_by (reference 180, howto 365)")
  .option("--draft-days <n>", "draft created more than N days ago", "30")
  .option("--report", "also write the report, with lint and golden results, to wiki/_meta/reports/<date>.md and commit it (the weekly pass reads it)")
  .option("--keep <n>", "with --report: how many dated reports to keep", "12")
  .action((o: { unreferencedDays: string; reviewDays?: string; draftDays: string; report?: boolean; keep: string }) => {
    try {
      const { cfg, json } = cfgFrom();
      const r = audit(cfg, { unreferencedDays: Number(o.unreferencedDays), reviewDays: o.reviewDays === undefined ? null : Number(o.reviewDays), draftDays: Number(o.draftDays) });
      const written = o.report ? writeAuditReport(cfg, r, { keep: Number(o.keep), checks: collectChecks(cfg) }) : null;
      out(json, written ? { ...r, reportFile: written.file, removed: written.removed, sync: written.sync } : r, () => {
        if (written) console.log(`report: ${written.file}${written.removed.length ? `  (removed ${written.removed.join(", ")})` : ""}${written.sync.messages.length ? `  ${written.sync.messages.join("; ")}` : ""}`);
        const section = (title: string, rows: { id: string; reads?: number; updated?: string; lastRead?: string | null; reviewBy?: string | null; verifiedOn?: string | null }[]) => {
          console.log(`${title} (${rows.length})`);
          for (const e of rows) console.log(`  ${e.id}${e.updated ? `  updated ${e.updated}` : ""}${e.verifiedOn ? `  verified ${e.verifiedOn}` : ""}${e.reviewBy ? `  review_by ${e.reviewBy}` : ""}${e.reads !== undefined ? `  reads ${e.reads}` : ""}${e.lastRead ? `  last ${e.lastRead}` : ""}`);
        };
        console.log(`hosts reporting: ${r.hostsReporting.join(", ") || "(none)"}`);
        section("unreviewed -> re-check against sources, then doltap verify", r.unreviewed);
        section("unreferenced -> check discoverability (hub links, title, tags)", r.unreferenced.map((e) => ({ ...e, reviewBy: null, verifiedOn: null })));
        section("lingering drafts -> verify or deprecate", r.lingeringDrafts);
        section("verification candidates -> drafts read often; verify from a session that followed them", r.verifyCandidates);
        section("summaries behind the page -> re-read the page, rewrite the summary", r.staleSummaries.map((s) => ({ id: `${s.id}  ${s.edits} section edits since the summary` })));
        section("linked only through a hub -> link related pages under Related", r.hubOnly.map((id) => ({ id })));
        section("orphans -> link from a hub or page", r.orphans.map((id) => ({ id })));
        section("deprecated but still linked", r.deprecatedStillLinked.map((d) => ({ id: `${d.id} <- ${d.linkedFrom.join(", ")}` })));
        section("conflict files -> merge (doltap resolve)", r.conflictFiles.map((id) => ({ id })));
        section("unused tags -> doltap tags remove", r.unusedTags.map((id) => ({ id })));
        section("most read", r.mostRead);
        console.log(`search misses (${r.searchMisses.length} of ${r.searchCount} searches on this host) -> reword title/summary or add a page`);
        for (const m of r.searchMisses) console.log(`  "${m.query}" -> opened ${m.opened} (${m.rank ? `rank ${m.rank}` : "not returned"})  x${m.count}  last ${m.last}`);
      });
    } catch (e) { fail(e); }
  });

// ---------------------------------------------------------------- golden
program
  .command("golden [file]")
  .description("run the golden query set (default wiki/_meta/golden.json: [{query, expect}]) and list queries whose page is not first; exit 1 on misses")
  .action((file: string | undefined) => {
    try {
      const { cfg, json } = cfgFrom();
      const r = runGolden(cfg, file ? resolve(file) : undefined);
      out(json, r, () => {
        if (!r.file) { console.log("no golden set: create wiki/_meta/golden.json as a JSON array of {query, expect}"); return; }
        for (const m of r.misses) console.log(`miss  "${m.query}" -> ${m.got.slice(0, 3).join(", ") || "(none)"}  expected ${m.expect}${m.rank ? ` (rank ${m.rank})` : " (not returned)"}${m.note ? `  # ${m.note}` : ""}`);
        console.log(`${r.total - r.misses.length}/${r.total} golden queries first`);
      });
      if (r.misses.length) process.exit(1);
    } catch (e) { fail(e); }
  });

// ---------------------------------------------------------------- doctor
program
  .command("doctor")
  .description("run every health check of the maintenance routine (repo, sync age, services, lint, tags, index, secrets, logs, integration); exit 1 on failures")
  .option("--healthz <url>", "also probe a public /healthz URL (no token in it)")
  .option("--no-services", "skip the scheduler and HTTP service checks")
  .option("--quiet", "print only warnings and failures")
  .action(async (o: { healthz?: string; services: boolean; quiet?: boolean }) => {
    try {
      const { cfg, json } = cfgFrom();
      const r = await doctor(cfg, { services: o.services, healthzUrl: o.healthz, extra: o.services ? integrationChecks() : [] });
      out(json, r, () => {
        printChecks(r.checks, !!o.quiet);
        console.log(`${r.failures} failure(s), ${r.warnings} warning(s) on ${r.host} (${r.root})`);
      });
      if (!r.ok) process.exitCode = 1;
    } catch (e) { fail(e); }
  });

// ---------------------------------------------------------------- upgrade
program
  .command("upgrade")
  .description("compare this wiki with the skeleton shipped in this version; --apply merges .gitignore/.gitattributes lines and replaces Obsidian config and templates, PROTOCOL changes are shown for manual merge")
  .option("--diff", "print unified diffs for differing files")
  .option("--apply", "write the applicable changes and commit them")
  .action((o: { diff?: boolean; apply?: boolean }) => {
    try {
      const { cfg, json } = cfgFrom();
      const plan = planUpgrade(cfg, { diff: !!o.diff });
      const result = o.apply ? applyUpgrade(cfg, plan) : null;
      out(json, { ...plan, result }, () => {
        console.log(`skeleton ${plan.skeletonVersion}`);
        for (const i of plan.items) {
          if (i.status === "same" || (i.class === "page" && i.status === "differs")) continue;
          const what = i.class === "page" ? "example page not in this wiki (optional; see the skeleton in the doltap package)" : i.class === "review" ? "differs; merge by hand (doltap upgrade --diff)" : i.status === "missing" ? "missing; --apply adds it" : i.class === "merge" ? `--apply appends: ${i.addLines?.join(" | ")}` : "differs; --apply replaces it";
          console.log(`${i.status.padEnd(8)} ${i.path.padEnd(44)} ${what}`);
          if (i.diff) console.log(i.diff.trimEnd());
        }
        if (!plan.applicable.length && !plan.review.length) console.log("up to date with the shipped skeleton");
        if (result) {
          console.log(result.applied.length ? `applied: ${result.applied.join(", ")}` : "nothing applied");
          for (const n of syncNotes(result.sync)) console.log(`note: ${n}`);
          if (result.skipped.length) console.log(`left for manual merge: ${result.skipped.join(", ")}`);
        }
      });
    } catch (e) { fail(e); }
  });

// ---------------------------------------------------------------- schedule
const schedule = program.command("schedule").description("periodic `doltap sync` via launchd (macOS) or crontab");
schedule.command("install").description("install the periodic sync for this wiki (launchd, Task Scheduler or crontab); re-run after a Node or doltap upgrade").option("--every <minutes>", "interval (under 60, or a multiple of 60)", "10").option("--report-every <days>", "also write the audit report (audit, lint, golden) when the newest is this many days old; set it on one always-on machine").action((o: { every: string; reportEvery?: string }) => {
  try {
    const { cfg, json } = cfgFrom();
    // Unix: launchd/cron run the `wiki` shim; Windows: schtasks runs node + the bootstrap JS entry.
    const bin = process.platform === "win32" ? windowsSchedulerEntry() : process.argv[1];
    const reportEvery = o.reportEvery === undefined ? undefined : Number(o.reportEvery);
    if (reportEvery !== undefined && !(Number.isInteger(reportEvery) && reportEvery > 0)) throw new Error(`--report-every must be a positive number of days (got ${o.reportEvery})`);
    const r = installSchedule(cfg, bin, Number(o.every), reportEvery);
    out(json, r, () => console.log(`${r.platform}: ${r.detail}`));
  } catch (e) { fail(e); }
});
schedule.command("uninstall").description("remove this wiki's periodic sync job (and a pre-0.10 global one)").action(() => { try { const r = uninstallSchedule(cfgFrom().cfg); out(!!program.opts<GlobalOpts>().json, r, () => console.log(`${r.platform}: ${r.detail}`)); } catch (e) { fail(e); } });
schedule.command("status").description("whether the periodic sync job is installed and loaded, its interval, and commits it has not been able to push").action(() => {
  try {
    const { cfg, json } = cfgFrom();
    const r = scheduleStatus(cfg);
    const u = unpushed(cfg);
    const stuck = unpushedWarning(u);
    out(json, { ...r, unpushed: u }, () => {
      console.log(`${r.platform}: ${r.installed ? "installed" : "not installed"} — ${r.detail}`);
      if (stuck) console.log(`WARNING: ${stuck}`);
    });
  } catch (e) { fail(e); }
});

// ---------------------------------------------------------------- serve (always-on HTTP MCP)
const serve = program.command("serve").description("always-on HTTP MCP server for remote clients (claude.ai connectors, other machines)");
/** Mask the 64-hex path token in a connector URL for anything that is printed. */

/** Create the HTTP path token if missing and keep the file private, before any service reads it. */
function ensureToken(cfg: WikiConfig, rotate = false): string {
  const p = join(cfg.stateDir, "http-token");
  if (rotate || !existsSync(p)) {
    // Temp file and rename: a service reading the token at that moment sees the old or the new one, never an empty file.
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, randomBytes(32).toString("hex") + "\n", { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, p);
  }
  chmodSync(p, 0o600);
  return p;
}

serve.command("install").description("install and (re)start the always-on HTTP MCP service for this wiki (macOS launchd; other platforms get the command to run)").option("--port <n>", "listen port", "8765").option("--host <h>", "bind address", "127.0.0.1").option("--show-url", "print the local URL including the secret token").action((o: { port: string; host: string; showUrl?: boolean }) => {
  try {
    const { cfg, json } = cfgFrom();
    const binDir = resolve(process.argv[1], "..");
    const mcpBin = existsSync(join(binDir, "doltap-mcp")) ? join(binDir, "doltap-mcp") : "doltap-mcp";
    const tokenFile = ensureToken(cfg);
    const r = installHttpService(cfg, mcpBin, Number(o.port), o.host);
    const token = readFileSync(tokenFile, "utf8").trim();
    const url = `http://${o.host}:${o.port}/${token}/mcp`;
    out(json, { ...r, url: o.showUrl ? url : maskToken(url), tokenFile }, () => {
      console.log(`${r.platform}: ${r.detail}`);
      console.log(`local MCP URL: ${o.showUrl ? url : `${maskToken(url)}  (token: doltap serve token, or --show-url)`}`);
    });
  } catch (e) { fail(e); }
});
serve.command("uninstall").description("stop and remove this wiki's HTTP service (and a pre-0.10 global one)").action(() => { try { const r = uninstallHttpService(cfgFrom().cfg); out(!!program.opts<GlobalOpts>().json, r, () => console.log(`${r.platform}: ${r.detail}`)); } catch (e) { fail(e); } });
serve.command("status").description("whether the HTTP service is installed and running, with its pid, host and port").action(() => { try { const r = httpServiceStatus(cfgFrom().cfg); out(!!program.opts<GlobalOpts>().json, r, () => console.log(`${r.platform}: ${r.detail}`)); } catch (e) { fail(e); } });
serve.command("token").description("print the secret path token (rotate with --rotate: a running service picks the new one up within seconds and the old one stops working; then re-register remote clients)").option("--rotate").option("--quiet", "do not print the token (use with --rotate in scripts and agent sessions)").action((o: { rotate?: boolean; quiet?: boolean }) => {
  try {
    const { cfg } = cfgFrom();
    const p = ensureToken(cfg, !!o.rotate);
    if (o.quiet) { if (o.rotate) console.error(`token rotated: ${p} (the running service re-reads it; the old token no longer works; re-register remote clients with the new URL)`); return; }
    process.stdout.write(readFileSync(p, "utf8"));
  } catch (e) { fail(e); }
});

serve.command("calls").description("who called which tool over HTTP, from <state dir>/logs/http-calls.log (no arguments or tokens are logged)").option("--since <days>", "window in days", "7").option("-n, --limit <n>", "recent lines to print", "20").action((o: { since: string; limit: string }) => {
  try {
    const { cfg, json } = cfgFrom();
    const since = new Date(Date.now() - Number(o.since) * 86400000).toISOString();
    const calls = readCalls(cfg, since);
    const summary = summarizeCalls(calls);
    const recent = calls.slice(-Number(o.limit));
    out(json, { since, calls: calls.length, summary, recent }, () => {
      if (!calls.length) { console.log(`no HTTP calls in the last ${o.since} day(s) (${callLogPath(cfg)})`); return; }
      console.log(`${calls.length} call(s) in the last ${o.since} day(s)`);
      for (const r of summary) console.log(`  ${r.client.padEnd(16)} ${String(r.calls).padStart(5)} calls  ${r.errors ? `${r.errors} not 2xx  ` : ""}last ${r.last.slice(0, 16)}  ${r.tools.slice(0, 4).map(([t, n]) => `${t} ${n}`).join(", ")}`);
      console.log("recent:");
      for (const c of recent) console.log(`  ${c.ts.slice(0, 19)} ${c.client.padEnd(16)} ${c.method.padEnd(12)} ${c.tool.padEnd(22)} ${c.status.padEnd(8)} ${c.ms} ms`);
    });
  } catch (e) { fail(e); }
});

// Named HTTP client tokens (<state dir>/http-clients.json, read by doltap-mcp --http on each request).
interface HttpClientRec { token: string; readOnly: boolean; created: string; expires?: string }
/** `--expires 90` (days from today) or `--expires 2027-01-31`; returns YYYY-MM-DD. */
function expiryDate(v: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const days = Number(v.replace(/d$/, ""));
  if (!Number.isInteger(days) || days <= 0) throw new Error("--expires takes a number of days (e.g. 90) or a date (YYYY-MM-DD)");
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}
function daysLeft(expires: string | undefined): number | null {
  return expires ? Math.ceil((Date.parse(expires + "T23:59:59Z") - Date.now()) / 86400000) : null;
}
function clientsFile(cfg: WikiConfig): string { return join(cfg.stateDir, "http-clients.json"); }
function loadClientRecs(cfg: WikiConfig): Record<string, HttpClientRec> {
  const p = clientsFile(cfg);
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as Record<string, HttpClientRec>) : {};
}
function saveClientRecs(cfg: WikiConfig, recs: Record<string, HttpClientRec>): void {
  const p = clientsFile(cfg);
  writeFileSync(p, JSON.stringify(recs, null, 2) + "\n", { mode: 0o600 });
  chmodSync(p, 0o600);
}
const client = serve.command("client").description("named tokens for remote clients: commits carry the name, --read-only tokens cannot write");
client.command("add <name>").description("create a token for a client and print it (pipe it to the clipboard; it is not shown again)").option("--read-only").option("--expires <days|date>", "last day the token works: days from today or YYYY-MM-DD (default: never)").action((name: string, o: { readOnly?: boolean; expires?: string }) => {
  try {
    const { cfg } = cfgFrom();
    assertClientName(name);
    const recs = loadClientRecs(cfg);
    if (recs[name]) throw new Error(`client ${name} exists; remove it first to issue a new token`);
    const token = randomBytes(32).toString("hex");
    recs[name] = { token, readOnly: !!o.readOnly, created: new Date().toISOString().slice(0, 10), ...(o.expires ? { expires: expiryDate(o.expires) } : {}) };
    saveClientRecs(cfg, recs);
    console.error(`client ${name} added (${o.readOnly ? "read-only" : "full access"}${recs[name].expires ? `, expires ${recs[name].expires}` : ""}); the token follows on stdout`);
    process.stdout.write(token + "\n");
  } catch (e) { fail(e); }
});
client.command("list").description("named clients with access level, creation and expiry").action(() => {
  try {
    const { cfg, json } = cfgFrom();
    const recs = loadClientRecs(cfg);
    const rows = Object.entries(recs).map(([name, r]) => ({ name, readOnly: r.readOnly, created: r.created, expires: r.expires ?? null, daysLeft: daysLeft(r.expires) }));
    out(json, rows, () => {
      if (!rows.length) console.log("(no named clients; only the default token)");
      for (const r of rows) console.log(`${r.name.padEnd(20)} ${r.readOnly ? "read-only" : "full     "} created ${r.created}  ${r.expires ? (r.daysLeft! < 0 ? `EXPIRED ${r.expires}` : `expires ${r.expires} (${r.daysLeft} d)`) : "never expires"}`);
    });
  } catch (e) { fail(e); }
});
client.command("extend <name>").description("set a new expiry for a client token (the token itself stays)").requiredOption("--expires <days|date>", "days from today or YYYY-MM-DD; \"never\" removes the expiry").action((name: string, o: { expires: string }) => {
  try {
    const { cfg } = cfgFrom();
    const recs = loadClientRecs(cfg);
    if (!recs[name]) throw new Error(`no client named ${name}`);
    if (o.expires === "never") delete recs[name].expires; else recs[name].expires = expiryDate(o.expires);
    saveClientRecs(cfg, recs);
    console.log(`client ${name} now ${recs[name].expires ? `expires ${recs[name].expires}` : "never expires"}`);
  } catch (e) { fail(e); }
});
client.command("remove <name>").description("revoke a client token; the running service stops accepting it at once").action((name: string) => {
  try {
    const { cfg } = cfgFrom();
    const recs = loadClientRecs(cfg);
    if (!recs[name]) throw new Error(`no client named ${name}`);
    delete recs[name];
    saveClientRecs(cfg, recs);
    console.log(`removed client ${name}; its token stops working on the next request`);
  } catch (e) { fail(e); }
});

// ---------------------------------------------------------------- integrations (agent clients)
const INTEGRATIONS_DIR = fileURLToPath(new URL("../integrations/", import.meta.url));

/** Command that starts the stdio MCP server: the `doltap-mcp` shim next to this binary, or node + the JS entry on Windows. */
function stdioMcpCommand(): string[] {
  const binDir = resolve(process.argv[1], "..");
  if (process.platform !== "win32") return [existsSync(join(binDir, "doltap-mcp")) ? join(binDir, "doltap-mcp") : "doltap-mcp"];
  try { return ["node", createRequire(import.meta.url).resolve("@bluekds/doltap-mcp/dist/main.js")]; } catch { return ["doltap-mcp"]; }
}

function claudeCli(args: string[], allowFail = false): string | null {
  try { return execFileSync("claude", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(); } catch (e) { if (allowFail) return null; throw e; }
}

const integrations = program.command("integrations").description("install the skill, global instruction and MCP registration for an agent client");
const stdioSpecFor = (root: string, agent: string) => { const [command, ...args] = stdioMcpCommand(); return { command, args, env: { DOLTAP_ROOT: root, DOLTAP_AGENT: agent } }; };
integrations
  .command("install <client>")
  .description(`supported clients: ${ALL_CLIENTS.join(", ")} (claude = Claude Code via its CLI; codex, cursor, antigravity, gemini = their user-level config file, where antigravity is the Antigravity CLI (agy, formerly Gemini CLI) and gemini the legacy Gemini CLI; generic = print JSON for any other MCP client)`)
  .option("--remote [url]", "register the always-on HTTPS endpoint instead of the local stdio server; omit the value to read it from $DOLTAP_REMOTE_URL (keeps the token out of shell history)")
  .option("--dry-run", "print what would change without writing anything")
  .option("--show-url", "with generic: print the remote URL unmasked")
  .option("--name <server>", "MCP server name in Claude Code (claude only); use another name to register a second wiki, e.g. --root ~/team-wiki --name doltap-team", "doltap")
  .action((client: string, o: { remote?: string | true; dryRun?: boolean; showUrl?: boolean; name: string }) => {
    try {
      if (!(ALL_CLIENTS as readonly string[]).includes(client)) throw new Error(`unsupported client: ${client} (supported: ${ALL_CLIENTS.join(", ")})`);
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(o.name)) throw new Error(`--name must be lowercase letters, digits, dash or underscore (got ${JSON.stringify(o.name)})`);
      if (o.name !== "doltap" && client !== "claude") throw new Error("--name is only supported for the claude client");
      if (o.remote === true) {
        o.remote = process.env.DOLTAP_REMOTE_URL;
        if (!o.remote) throw new Error("--remote given without a URL and $DOLTAP_REMOTE_URL is not set");
      }
      const json = !!program.opts<GlobalOpts>().json;
      if (client === "generic") {
        const root = o.remote ? null : cfgFrom().cfg.root;
        const snippets = genericSnippets(stdioSpecFor(root ?? "<wiki-root>", "<client-name>"), o.remote ? (o.showUrl ? o.remote : maskToken(o.remote)) : null);
        out(json, { client, stdio: snippets.stdio, http: snippets.http }, () => {
          console.log("# stdio (local clone; set DOLTAP_AGENT to the client's name, it lands in commit trailers):");
          console.log(snippets.stdio);
          if (snippets.http) { console.log("\n# streamable HTTP (always-on endpoint; the token is in the URL, keep the file private):"); console.log(snippets.http); }
          else console.log("\n# for the always-on endpoint, run again with --remote <url> (or --remote with $DOLTAP_REMOTE_URL set)");
          console.log("\n# instructions for the agent: the MCP resource wiki://protocol, or the section printed by `doltap integrations install cursor --dry-run`");
        });
        return;
      }
      if (client !== "claude") {
        const fc = client as FileClient;
        const root = o.remote ? null : cfgFrom().cfg.root;
        const r = register(fc, o.remote ? { remoteUrl: o.remote } : { stdio: stdioSpecFor(root!, fc) }, !!o.dryRun);
        out(json, { client, dryRun: !!o.dryRun, registered: !o.dryRun, file: r.file, instructionsFile: r.instructionsFile ?? null, actions: [maskToken(r.summary)] }, () => {
          console.log(root ? `wiki root: ${root}` : "remote endpoint (no local clone)");
          console.log(`${o.dryRun ? "would " : ""}${maskToken(r.summary)}`);
          if (r.manual) console.log(`\n${r.manual}`);
          if (!o.dryRun) console.log(`done: new ${fc} sessions will see the doltap server`);
        });
        return;
      }
      const src = join(INTEGRATIONS_DIR, "claude-code");
      const skillDir = join(homedir(), ".claude", "skills", "doltap");
      const claudeMd = join(homedir(), ".claude", "CLAUDE.md");
      const actions: string[] = [];
      const root = o.remote ? null : cfgFrom().cfg.root;
      actions.push(root ? `wiki root: ${root} (nearest wiki above the current directory, $DOLTAP_ROOT, or ~/.doltap; pass --root to override)` : `remote endpoint (no local clone)`);

      actions.push(`write ${join(skillDir, "SKILL.md")}`);
      if (!o.dryRun) {
        mkdirSync(skillDir, { recursive: true });
        writeFileSync(join(skillDir, "SKILL.md"), readFileSync(join(src, "skills", "doltap", "SKILL.md")));
      }

      const snippet = readFileSync(join(src, "CLAUDE.md.snippet"), "utf8");
      const existing = existsSync(claudeMd) ? readFileSync(claudeMd, "utf8") : "";
      if (existing.includes("## Doltap")) actions.push(`keep ${claudeMd} (already has a Doltap section)`);
      else {
        actions.push(`${existing ? "append Doltap section to" : "create"} ${claudeMd}`);
        if (!o.dryRun) {
          mkdirSync(join(homedir(), ".claude"), { recursive: true });
          writeFileSync(claudeMd, existing ? `${existing.trimEnd()}\n\n${snippet.replace(/^# Global instructions\n\n/, "")}` : snippet);
        }
      }

      const addArgs = o.remote
        ? ["mcp", "add", "-s", "user", "--transport", "http", o.name, o.remote]
        : ["mcp", "add", "-s", "user", o.name, "-e", `DOLTAP_ROOT=${root}`, "-e", "DOLTAP_AGENT=claude-code", "--", ...stdioMcpCommand()];
      // Never echo the token: the shown command carries the masked URL (the real one is in $DOLTAP_REMOTE_URL or the argument).
      const shown = maskToken(`claude ${addArgs.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}`);
      let registered = false;
      if (o.dryRun) actions.push(`run: claude mcp remove -s user ${o.name} (replaces an existing registration, if any)`, `run: ${shown}`);
      else if (claudeCli(["--version"], true) === null) actions.push(`claude CLI not found on PATH; run manually: ${shown}`);
      else {
        claudeCli(["mcp", "remove", "-s", "user", o.name], true);
        claudeCli(addArgs);
        registered = true;
        actions.push(`registered MCP server ${o.name} (${o.remote ? "http" : "stdio"}, user scope)`);
      }
      out(json, { client, dryRun: !!o.dryRun, registered, actions }, () => {
        for (const a of actions) console.log(a.startsWith("wiki root:") || a.startsWith("remote endpoint") ? a : `${o.dryRun ? "would " : ""}${a}`);
        if (registered) console.log("done: new Claude Code sessions will see the doltap server and skill");
        else if (!o.dryRun) console.log("skill and instruction installed; register the MCP server with the command above");
      });
    } catch (e) { fail(e); }
  });
/** Checks on the Claude Code integration: installed skill copy, CLAUDE.md section, MCP registration. Other clients: whether their config file names doltap. */
function integrationChecks(): DoctorCheck[] {
  const checks: DoctorCheck[] = [];
  for (const r of registrations()) checks.push(r.transport ? { name: r.client, status: "ok", detail: `doltap registered (${r.transport}) in ${r.file}` } : { name: r.client, status: "skip", detail: `not registered (doltap integrations install ${r.client})` });
  const packaged = join(INTEGRATIONS_DIR, "claude-code", "skills", "doltap", "SKILL.md");
  const installed = join(homedir(), ".claude", "skills", "doltap", "SKILL.md");
  const digest = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 12);
  if (!existsSync(installed)) checks.push({ name: "skill", status: "warn", detail: `no skill at ${installed}`, fix: "doltap integrations install claude" });
  else if (digest(installed) !== digest(packaged)) checks.push({ name: "skill", status: "warn", detail: `installed skill differs from the one shipped with doltap ${PKG_VERSION}`, fix: "doltap integrations install claude" });
  else checks.push({ name: "skill", status: "ok", detail: `skill matches doltap ${PKG_VERSION}` });
  const claudeMd = join(homedir(), ".claude", "CLAUDE.md");
  if (existsSync(claudeMd) && readFileSync(claudeMd, "utf8").includes("## Doltap")) checks.push({ name: "instructions", status: "ok", detail: `${claudeMd} has a Doltap section` });
  else checks.push({ name: "instructions", status: "warn", detail: `${claudeMd} has no Doltap section`, fix: "doltap integrations install claude" });
  if (claudeCli(["--version"], true) === null) { checks.push({ name: "mcp-registration", status: "skip", detail: "claude CLI not on PATH" }); return checks; }
  const reg = claudeCli(["mcp", "get", "doltap"], true);
  if (reg === null) checks.push({ name: "mcp-registration", status: "warn", detail: "doltap is not registered with Claude Code", fix: "doltap integrations install claude" });
  else {
    const type = /Type:\s*(\w+)/i.exec(reg)?.[1] ?? "registered";
    checks.push({ name: "mcp-registration", status: "ok", detail: `doltap registered (${maskToken(type)})` });
  }
  return checks;
}

integrations.command("status").description("report whether the installed skill, instruction section and MCP registration match this version").action(() => {
  try {
    const json = !!program.opts<GlobalOpts>().json;
    const checks = integrationChecks();
    out(json, { checks }, () => printChecks(checks, false));
  } catch (e) { fail(e); }
});

integrations
  .command("uninstall <client>")
  .description("remove the skill and the MCP registration (instruction sections are left for you to delete)")
  .option("--name <server>", "MCP server name to remove (claude only); with a non-default name the shared skill stays", "doltap")
  .action((client: string, o: { name: string }) => {
    try {
      if ((FILE_CLIENTS as string[]).includes(client)) { console.log(unregister(client as FileClient)); return; }
      if (client !== "claude") throw new Error(`unsupported client: ${client} (supported: ${ALL_CLIENTS.filter((c) => c !== "generic").join(", ")})`);
      const removed = claudeCli(["mcp", "remove", "-s", "user", o.name], true) !== null;
      if (o.name !== "doltap") { console.log(`MCP registration ${o.name} ${removed ? "removed" : "not found or claude CLI missing"}; the doltap skill and instruction section stay for the other wiki`); return; }
      const skillDir = join(homedir(), ".claude", "skills", "doltap");
      rmSync(skillDir, { recursive: true, force: true });
      console.log(`removed ${skillDir}; MCP registration ${removed ? "removed" : "not found or claude CLI missing"}; edit ${join(homedir(), ".claude", "CLAUDE.md")} by hand`);
    } catch (e) { fail(e); }
  });

// `doltap --reference` prints the command reference (docs/CLI.md) from the commander definitions; `--check <file>`
// exits 1 when that file differs, so CI catches a stale reference. Neither needs a wiki.
if (process.argv.includes("--reference")) {
  const { cliReference } = await import("./reference.js");
  process.exitCode = cliReference(program, process.argv);
} else {
  program.parseAsync(process.argv).catch(fail);
}
