# Changelog

## 0.15.0 (2027-01-01)

What a month of running one wiki on two machines and several agents showed was missing.

- **A push the remote keeps refusing is no longer a one-line note.** The refusal and when it started are recorded; `doltap sync` prints `WARNING: N commit(s) not pushed since <date>: <error>` with what to do and exits 1, `doltap schedule status` shows the same line, and `doltap doctor` fails its `remote` check. GitHub's GH007 (a private commit email) names the fix: the noreply address. Commits that merely wait for an unreachable remote are reported after a day
- **`doltap verify` / `wiki_verify` refuse to promote a draft without a session id.** The rule is that the verifier is not the author's session; an anonymous CLI call could not show that. Set `DOLTAP_SESSION` or pass `--session`. Re-checking a verified page is unchanged
- **A section edit points the writer back at the rest of the page.** `wiki_patch_section` and `doltap patch` return `review`: the summary, the headings, and a note to fix whatever now disagrees; after three section edits with the summary untouched the note says to rewrite it. PROTOCOL.md says the same (run `doltap upgrade --apply` in an existing wiki)
- **`doltap audit` lists what the weekly review looked for by hand**: verification candidates (howto, patterns and reference drafts read three times or more), summaries behind the page (five or more section edits since the summary was written) and pages linked only through a hub. `--report` also records lint and golden results
- **The scheduled sync can write that report**: `doltap schedule install --report-every 7` (or `doltap sync --report-every 7`) on one always-on machine writes `wiki/_meta/reports/<date>.md` when the newest is that old, so the mechanical part of maintenance no longer needs an agent session
- **Read stats are committed once a week per machine** instead of up to four times a day (`DOLTAP_STATS_HOURS`, default 168); stats commits were about half of a wiki's history
- `lint_ignore` in a page's frontmatter switches off `language`, `section-empty`, `asset-too-large` or `asset-type` for that page (`doltap meta --lint-ignore language`, `wiki_set_meta lint_ignore`), for a page that must quote non-English UI labels. Errors cannot be ignored
- `doltap meta --remove-tag` / `wiki_set_meta remove_tags` take a tag off a page (it keeps at least one)
- `doltap tags add` without `--group` says the tag went under `other` and lists the groups; `wiki_add_tag` returns them

## 0.14.1 (2026-12-10)

- **Windows: the scheduled sync no longer flashes a console window.** The Task Scheduler opened a visible console for `sync.cmd` on every run; the task now starts it through `conhost.exe --headless`. Re-run `doltap schedule install` after upgrading (it re-creates the task with `schtasks /Create /F`, which needs no password)
- Windows: the scheduled task runs the CLI's bootstrap (`main.js`) instead of `cli.js`, so `sync.log` no longer ends each run with node:sqlite's ExperimentalWarning
- CI: pull requests run Linux on Node 22 and 24, macOS and Windows on Node 24; a push to main runs Linux only, since its squash-merged pull request already passed; every OS on both Node versions runs on demand and before each release, which now waits for that matrix. Prose-only changes (root Markdown, docs/ except the generated references, the showreel) skip CI. Windows runners keep temp files on the D: drive and turn off Defender's real-time scan
- Publish: the registry check waits up to 10 minutes for a new version to show up

## 0.14.0 (2026-11-10)

- **`doltap integrations install antigravity`**: Gemini CLI is now the Antigravity CLI (`agy`), which reads MCP servers from `~/.gemini/config/mcp_config.json` (a remote endpoint as `serverUrl`) and global rules from `~/.gemini/GEMINI.md`. `integrations status` and `uninstall` know it. `gemini` keeps writing the legacy Gemini CLI's `~/.gemini/settings.json` and now points to `antigravity`
- `doltap search` printed the snippet line with a doubled ellipsis (`…  … text`) for a mid-page match and a stray one for a match at the start; it now prints the index's own cut marks only
- docs/FAQ.md: how Doltap differs from CLAUDE.md / AGENTS.md, vendor memories, auto-capture memory tools, Basic Memory, mem0 and an Obsidian vault with an MCP server, with links to each project's documentation; ai-memory is compared on scope (one repository vs everything you work on), time, writing and sharing
- An agent demo (`tools/showreel/demo.html`, `./build.sh demo`, 16:9 and 4:5): Claude Code records a fix, Antigravity CLI on another machine finds it. Prompts, tool calls and answers come from real sessions on a public sample wiki, recorded by `agent-demo.sh`
- Tests: the v0.8 lock test checks that a search answers before the queued write instead of within one second, and releases the lock in `finally`; a slow Windows runner had failed the bound and the held lock broke the next test

## 0.13.2 (2026-11-10)

Second independent audit (Gemini 3.8 Flash through the Antigravity CLI, on v0.13.1, briefed with docs/SECURITY-AUDIT-SCOPE.md and the list of surfaces changed since the first one). Four findings, all confirmed against the code and fixed with regression tests (`packages/core/test/v0132-audit.test.ts`, `packages/mcp/test/v0112-http.test.ts`):

- **Critical: the 0.11.2 Obsidian fix checked only the file, not its directories.** A pushed symlink at `wiki/.obsidian` or `wiki/.obsidian/plugins` pointing at a host directory still made the sync check read a JSON file there and echo its array into the warning. Every path component below the root is now checked before reading, and the link is reported
- **Medium: the same gap in the golden set.** A symlinked `wiki/_meta` made `doltap golden` read a host file as its query list. The wiki's own golden file is now checked component by component
- **Low: a disallowed Host could tell a valid token from an invalid one** (421 vs 404). The Host check now runs before the token is looked at; every disallowed Host gets 421
- **Low: Windows device names were accepted as attachment names** (`con.png`, `nul.txt`, and names ending in a dot), which a Windows clone cannot check out. `doltap assets add` refuses them and lint reports one that arrived through git (`asset-reserved-name`, an error)

## 0.13.1 (2026-11-10)

- **Closing the HTTP server leaves no `git push` behind.** A write scheduled a background push 500 ms later on a timer that `close()` never cleared, and `close()` did not wait for a push already running, so a push could start or keep running in the wiki after the server stopped (a service restart, or a test removing its temp repo: on Windows the directory stayed locked and CI failed with EBUSY). Now `close()` cancels scheduled pushes, waits for a running one (bounded by the remote timeout) and turns later flushes into no-ops; the pending push is kept for the scheduler
- Tests: the two-machine fixture disables automatic `git gc` / maintenance in its clones, and on Windows a temp dir still locked after ten retries is reported instead of failing the run

## 0.13.0 (2026-11-09)

Two ideas from reviewing NVIDIA's auto-ontology (its `check_answerable` tool and per-term synonyms), implemented inside doltap with no new dependency:

- **Search tells how well each hit covers the query.** Every hit carries `coverage` (0 to 1, the share of the query's term weight it contains, rare terms weighing more) and `unmatched_terms` (what it lacks); `doltap search` prints "coverage 60%, missing: …" when a hit lacks terms. Low coverage on every hit means the wiki has nothing on the question yet: the agent solves it and writes the page. PROTOCOL section 1, the server instructions and the Claude Code skill say so
- **`aliases` in frontmatter.** Other names for a page's subject (a codename, a host nickname, an old product name: `aliases: [DGX Spark, ai-server]`) are indexed with the title and count toward the title boost, so a page is found under any of its names. `wiki_upsert` and `doltap add --aliases` set them, `wiki_set_meta` and `doltap meta --aliases` replace them (empty removes). Lint `aliases-invalid` checks the shape (up to 20 names, each non-empty and at most 80 characters). The index gains a column; it is rebuilt once on first use

## 0.12.0 (2026-11-09)

Search ranking, from the weekly review of the live wiki: a long maintenance page that mentions every operational word kept winning natural-language queries whose answer was a dedicated page (17 of 19 golden queries first, and "call the gb10 ai server from another machine" returned the maintenance page).

- **One candidate pool ranked by bm25.** Pages containing every query term used to come first whatever their score, so a page whose title answers the question but lacks one generic word ("machine") lost to any long page containing them all. Candidates now come from one OR query ranked by bm25 (which already weighs terms by rarity and normalises for length) times the confidence, recency and title boosts
- **Coverage weighted by rarity.** A hit's score is scaled by the squared share of the query's term weight it contains, each term weighted by how rare it is in the wiki: missing a distinctive term ("rotate") costs about half the score, missing a common one a few percent. A hit must still contain at least half of the terms
- **Question words are not search terms.** `where`, `does`, `which`, `can`, `should`, `another` and similar words are dropped from queries; `set` and `new` are kept ("set up the wiki on a new machine")
- **Title matches count more, and the slug counts as title** (`TITLE_BOOST` 0.15 → 0.3): with common query words bm25 is near zero and the title is the real signal
- The golden fixture vault gains a long maintainer handbook and four natural-language queries that failed before; the live wiki's golden set goes from 17/19 to 18/19 with the three spot-check queries of the review now first. Search latency is unchanged (docs/BENCH.md)

## 0.11.2 (2026-11-06)

First independent audit of a release (v0.11.1), run by an agent from another vendor (Gemini 3.8 Flash through the Antigravity CLI) on a fresh clone with only docs/SECURITY-AUDIT-SCOPE.md as its brief. Seven findings, all confirmed against the code, all fixed here with regression tests (`packages/core/test/v0112-audit.test.ts`, `packages/mcp/test/v0112*.test.ts`):

- **Critical: a pushed symlink at `.obsidian/community-plugins.json` (or `plugins/dataview/data.json`) made the Obsidian check read any JSON file on the host and echo its array into the sync warning.** The check now refuses symlinks and reports them instead
- **High: the write tools accepted `_meta/...` ids.** `wiki_patch_section`, `wiki_set_meta`, `wiki_verify`, `wiki_deprecate` and `wiki_resolve_conflict` could rewrite `_meta/PROTOCOL.md` or a category template, because the id syntax allowed a leading underscore and the lint gate saw no new errors on a file that never had frontmatter. Write tools now take content pages only (`<category>/...` and `Home`)
- **High: reading the `wiki://index` resource wrote `wiki/_meta/index.md`**, read-only tokens included, outside the write lock. The resource is rendered in memory; only `doltap sync` / `reindex` and `wiki_sync` write the file
- **Medium: `wiki_audit` returned search query text to every client**, read-only ones included, although the committed report deliberately omits it (a query can carry a pasted secret). Clients now get the page opened, its rank and the count
- **Medium: `/healthz` answered before the Host check**, so a DNS-rebinding page could probe it; it is behind the same check now. The `*.ts.net` allowance stays (that zone is Tailscale's, not an attacker's) and `DOLTAP_HTTP_ALLOWED_HOSTS` can narrow it
- Low: `golden.json` read through a symlink; Windows reserved device names (`con`, `nul`, `com1`…) accepted as page ids. Both refused

## 0.11.1 (2026-11-05)

From the first real Windows run (Task Scheduler on a Korean Windows 11, Node via nvm-windows):

- **The scheduled sync on Windows ran but exited 1 before writing a log**: the Task Scheduler read the nested quotes of the inline `cmd /c "..."` action differently from a shell. `doltap schedule install` now writes a one-line `sync.cmd` in the state dir and registers the task as that single quoted path; the log is guaranteed and the action survives any path
- `doltap schedule status` showed `(unknown)` on a localised Windows ("상태:" instead of "Status:"); it now reads the CSV form of `schtasks /Query`, which has no labels, and shows the next run time
- The wiki id no longer starts with a dot when the root is `~/.doltap` (`doltap-<hash>` instead of `.doltap-<hash>`), so the state dir is not a hidden folder and the task name reads normally. A state dir created under the dotted id is renamed on first use; the dotted task and service names are removed by the install commands like the pre-0.10 global ones. Mac and Linux roots whose real path is not dotted are unaffected

## 0.11.0 (2026-11-04)

- **Releases publish themselves**: pushing a `v*` tag on `main` runs the Publish workflow (`.github/workflows/publish.yml`), which checks that the tag matches the package versions, runs the whole suite, publishes `@bluekds/doltap-core`, `@bluekds/doltap-mcp` and `doltap-wiki` through npm trusted publishing with provenance, waits for the registry and clean-installs the CLI. No npm token or one-time password; a manual run with `dry_run` rehearses it. `tools/publish.sh` stays as the fallback
- **CLI reference generated from the code**: docs/CLI.md lists every command, argument, option and default, rendered by `doltap --reference` from the commander definitions; `npm run reference` writes it next to docs/TOOLS.md and `reference:check` (CI, publish) fails when either drifts. Closes the 1.0 "every tool and flag documented" item
- A stale write lock (dead owner, or empty past its grace) is taken over by renaming our own lock file into place and reading it back, instead of unlink-and-recreate, where two waiters that judged the same lock stale could each end up believing they held it (audit M11 follow-up)

## 0.10.0 (2026-11-04)

Per-machine state leaves the git tree. This is the root fix for the 0.9 security finding S2 (files pushed under `.doltap/` landing as this machine's token, client list or lock) and it changes where things live, hence the minor bump.

- **State directory**: the index, write lock, sync state, HTTP token, client list and logs now live in `$XDG_STATE_HOME/doltap/<wiki-id>/` (default `~/.local/state/doltap/<wiki-id>/`; Windows `%LOCALAPPDATA%\doltap\state\<wiki-id>\`), never inside the clone. `<wiki-id>` is `<root name>-<8 hex of the root's real path>`. `DOLTAP_STATE_HOME` moves the base, `DOLTAP_STATE_DIR` pins one wiki's directory. `doltap doctor` shows the path in its `state` check
- **Migration**: the first command of 0.10 on a clone that still has `<root>/.doltap/` moves it over once (same token bytes, so no connector changes; a stale lock is dropped; files git tracks and symlinks stay behind and are reported). A `.doltap/` that appears in the clone later is never read: `doltap sync` warns when git tracks files there and `doctor` warns on the leftover
- **Services are named per wiki**: `com.doltap.sync.<wiki-id>`, `com.doltap.mcp.<wiki-id>`, Task Scheduler `DoltapSync-<wiki-id>`, and the crontab marker carries the id, so two wikis on one machine no longer replace each other's jobs. **After upgrading run `doltap serve install` and `doltap schedule install` once**: they remove the 0.x global entries and write new ones with the new log path; until then `status` and `doctor` say the job is "installed under the pre-0.10 global name". The 0.9.1 `--force` flags are gone (nothing to collide with any more)
- Tool errors mask the state directory as `<state>` alongside `<wiki>` for the root
- The `.doltap/` line stays in the skeleton `.gitignore` so a mixed-version fleet never commits the old directory

## 0.9.1 (2026-11-04)

Follow-up to the 0.9.0 audits: the medium and low findings (core M1–M10, M12, L1–L14; security S9–S14), each with a regression test.

- **A write that fails before its commit leaves a clean tree** (audit M1). When the commit itself failed (a hook, `index.lock` held by another process, no git identity), the page stayed on disk and staged: the retry was refused as "exists" and the next unrelated write swept the file into its own commit, attributing the page to the wrong session. Every writer now restores the previous bytes (or removes a new file), takes regenerated hubs back to HEAD and unstages, then rethrows. A page commit also takes only the paths of that write, so whatever else is staged stays staged
- **`doltap init --new` refuses a non-empty directory** (audit M10). It used to replace the directory's `.gitignore`, rename every `dot.*` file in it and commit everything, including an `.env`. It now stops unless `--force` is given; with `--force` the existing `.gitignore` / `.gitattributes` keep their lines and gain the skeleton's, only copied files are renamed and only the skeleton is committed
- **The lint gate blocks only errors the write introduces** (audit M6). A link broken by a hand commit, a tag removed from `tags.yaml` or a template that grew a required section used to freeze the page: verify, deprecate and every edit were refused with the old error. Such errors are still reported in `issues`, but only a new error refuses the write
- **Rewriting a page keeps its confidence** (audit M5). `wiki_upsert` with `replace` demoted a verified page to draft while keeping `verified_on`, revived a deprecated page (back into default search with `replaced_by` still set), and the rewriting session could then verify its own text. A rewrite now keeps the confidence, a deprecated page is refused ("edit the replacement or create a new page"), an explicit demotion clears `verified_by` / `verified_on`, and the session of every `wiki: rewrite` commit counts as an author for the self-promotion guard. `wiki_set_meta` / `doltap meta` refuse `confidence: deprecated` (use deprecate, which records the replacement) (L6)
- **Every git operation runs under the machine write lock** (audit M2). A read's auto-pull used to `pull --rebase --autostash` while another process was mid-write (index.lock failures, the M1 stranding), the stats commit went through a held lock, and `wiki_sync` regenerated hubs with the synchronous lock, blocking the HTTP event loop for up to 30 s. Auto-pull now takes the lock only if it is free and otherwise skips ("auto-pull skipped: another doltap write is in progress"); the stats commit and the whole of `wiki_sync` / `doltap sync` run under one lock, and the server's wait yields to the event loop with the configured timeout
- **Conflicts on generated files leave no copy** (audit M8, M9). Two machines adding pages to one category used to commit and push `<category>/_index.conflict-<host>.md`, and two hosts running `audit --report` on the same day left a `_meta/reports/<date>.conflict-<host>.md` that no resolve tool accepted. Hub pages and reports now take upstream on a conflict; the hub list is regenerated from the pages right after
- An async lock waiter queued behind a long writer gives up at its own deadline instead of running the write the client already abandoned (L9); `sync.json` is replaced through a temp file and rename (L12); a page deleted between the directory walk and its stat (a pull in another process) is dropped from the index instead of failing the search (L3); FTS rows share the page's rowid so re-indexing no longer scans the whole FTS table per page, and SQLite waits 15 s instead of 5 s for a busy index (L13; index rebuilt once on first use); stats, report and asset commits build their trailers with the same sanitiser as page commits (L14)
- **Search fallback trusts FTS** (audit M3). When not every term matched, the fallback kept a page only if a literal scan found the terms, although FTS had matched by stem or folded diacritics: "deploying configuring containers kubernetes" returned nothing for a page saying "deployed the configured containers". Which terms a fallback hit contains is now decided by FTS itself. Three times the requested candidates are fetched before the boosts re-rank, so the first hit no longer depends on `limit` (L1); a deprecated page comes after every live page even with `include_deprecated` (L2)
- Reads recorded by a host that stopped syncing no longer keep a page "referenced" for ever: only reads inside the unreferenced window count (L7); fences indented inside list items hide their content from link and asset extraction (L10); a percent-encoded attachment name (`my%20shot.png`) resolves to the file on disk (L10); `replaced_by: null` and `review_by: ~` read as absent instead of the strings "null" and "~" (I2)
- **The shared Obsidian config is checked for code-execution hooks** (audit S9). A collaborator with push access can add `wiki/.obsidian/plugins/<x>/main.js`, enable it in `community-plugins.json` or switch DataviewJS on, and Obsidian runs it with Node access on every machine that opens the vault. `doltap sync` and `doltap doctor` (check `obsidian`) now warn on a tracked plugin binary, a community plugin the skeleton does not ship, and `enableDataviewJs` / `enableInlineDataviewJs`. Doltap itself never runs any of it
- **HTTP service hardening** (audit S10–S14). Requests with no valid token are counted and written to the call log as one line per minute instead of one synchronous write per request; a client can hold at most 50 live MCP sessions and past that its own oldest is closed, so one token holder can no longer evict everybody else's; `doltap serve token --rotate` takes effect on the running service within seconds (the file is re-read by mtime and replaced atomically), so a leaked token stops working without a restart; tool errors replace the wiki's absolute path with `<wiki>`; `mcp-http`, `scheduler` and the other names doltap uses itself cannot be issued as client names; `--token` / `DOLTAP_HTTP_TOKEN` must be 64 hex; `doltap init --repo` passes the URL after `--`
- Lint warns `project-no-overview` on the topic pages of a project directory that has no `projects/<name>/_index`: until 0.9.1 MCP agents could not create that page (M12) and nothing noticed, so topic pages were listed straight in `projects/_index`
- `wiki_get` returns each conflict copy with its body in `conflict_copies`, so an MCP-only agent can merge (M7); `doltap schedule install --every` above 59 minutes must be a multiple of 60 (cron read `*/90` as hourly), and `schedule install` / `serve install` refuse to replace a job installed for another wiki root unless `--force` (L11)
- `wiki_upsert` accepts `projects/<slug>/_index` for a project overview, as PROTOCOL section 3 describes (M12); `wiki_set_meta` on a hub whose list was regenerated in the same write returns the on-disk rev (L8); `doltap patch`, `meta`, `verify`, `deprecate` and `resolve` exit 2 on a refusal with `--json` too (L5)

## 0.9.0 (2026-11-04)

Stabilization: two independent audits before tagging (security: 14 findings, core logic: 34), the critical and high items fixed here with regression tests, the rest tracked for 0.9.1. Plus the per-request reindex and a generated tool reference. No index schema change.

- **A conflicted attachment keeps both versions, byte for byte** (audit C1 critical). When two machines added the same file under `wiki/_assets` with different bytes, sync rewrote the binary as UTF-8 text (a 4 KB PNG became 7 KB of garbage on both clones) or, above git's 1 MiB stdout buffer, deleted it on both, while reporting "conflicts: []". Index stages are now read as bytes with a large buffer, and anything under `wiki/` keeps the local version as `<name>.conflict-<host><ext>` (`x.conflict-laptop.png`), listed by sync, audit and doctor
- **Conflict copies are never overwritten** (audit H4). A second conflict on the same page from the same host used to replace the first copy, losing an unpushed hand edit; copies are now numbered (`<id>.conflict-<host>-2.md`)
- **A duplicated hub list no longer breaks every write** (audit H1, L4). A second `## Manual list` in a hub (which a section patch could add) made every page creation, metadata edit and deprecation throw and left the new page untracked. Hub regeneration now collapses duplicates; `wiki_patch_section` / `doltap patch` refuse content that carries a heading at the section's level or above (sub-headings are fine); lint warns `section-duplicate` on any page with two level-2 headings of one name
- **The secret filter covers attachments, tag descriptions and reports** (audit H3 high, S8, S5/M4). `doltap assets add` refused nothing: a `creds.txt` with a token was committed and pushed and only a later lint noticed. Text attachments are now scanned before they are copied (no `--force`), `wiki_add_tag` descriptions are scanned, and an audit report is scanned before it is committed. The committed report no longer carries search query text (a query can hold a pasted secret or text meant to steer the maintenance agent, and the file is pushed to every clone); `doltap audit` still prints the queries on the host that made them
- **The connector URL is masked in every CLI error** (audit S7). A failing `claude mcp add` printed its whole command line, token included; every error message now passes through the mask, which also covers a bare `/<64 hex>` path and upper-case hex. Codex, Cursor and Gemini config files written with `--remote` are created mode 0600
- **Page parsing is linear; inputs are capped** (audit S4 high, S6). The heading regex went cubic on a long line of spaces (a 3 KB heading in one `wiki_patch_section` took 11 s and stalled the HTTP server for every client; 10 KB took minutes), and the wikilink, markdown-link, fence and credential-assignment patterns were quadratic on crafted input. Headings, fences and links are now parsed with linear patterns and string operations (fences also follow CommonMark: up to three spaces of indent, closed only by the same character at least as long; `## Using C#` keeps its `#`), a page over 1,000,000 characters is refused by the parser, tool inputs carry caps (`query` 500, `body`/`content` 256,000, titles and section names 200, evidence and sources 2,000 characters; see docs/TOOLS.md), and a search query keeps at most 32 terms. Asset links inside code spans or fences are examples, not attachments
- **`.doltap/` files that git tracks are never trusted** (audit S2 high, M11). A collaborator could `git add -f` a client list, token file or lock under the gitignored state dir and push it; every clone checked it out, the running HTTP server hot-reloaded the planted client list and accepted its token with full access, and a planted lock naming pid 1 refused every write for good. Now the HTTP server ignores a client list that git tracks, that is a symlink, or whose tokens are not 64 hex (stderr says why), and refuses to start on a tracked or symlinked token file; `doltap sync` prints a WARNING naming tracked state files and the `git rm --cached` fix; `doltap doctor` has a `state` check that fails on them. The write lock treats a dead owner (or pid 1) as stale at once instead of after two minutes, and replaces a symlink in its place
- **No symlink under the root is followed, for reading or writing** (audit S1 critical, S3, H2). Every file doltap touches now resolves through `safePath`, which lstats each path component below the root: pages, templates, PROTOCOL, tags.yaml, reports, stats, attachments, index.md. A collaborator who pushed `wiki/_meta/index.md` as a symlink to `~/.zshrc` used to get that file overwritten with index lines (and a page summary containing a newline put a shell command on its own line) on the victim's next `doltap sync`; a template symlinked to `.doltap/http-token` handed the full-access token to any read-only client; a symlinked page path let `wiki_upsert` write outside the wiki. Now index.md is recreated as a regular file, every other read or write refuses with "is a symbolic link", a planted stats file of another host is skipped by audit, and lint's `symlink` rule reports every link in the tree (previously only page files)
- **Tool reference generated from the server.** `doltap-mcp --reference` connects to the server in memory, lists tools and resources, and renders the JSON schemas the SDK derives from the zod input schemas as markdown; `npm run reference` writes docs/TOOLS.md and `npm run reference:check` (CI, the publish script, and a test) fails when the committed file no longer matches the code. Read tools now carry the MCP `readOnlyHint` annotation, which the reference shows as a Writes column and clients can use to decide what needs confirmation
- **A read no longer parses the whole wiki.** The incremental reindex that runs before every search, get and list used to read and parse every page and only then compare mtime and size with the index; now it stats the files and parses only the ones that changed. At five thousand pages the per-request cost drops from about 400 ms to about 60 ms (docs/BENCH.md). Lint and the asset listing, which need every page, ask for them explicitly (`reindex(false, { pages: true })`); a page whose frontmatter no longer parses is still reported, on every call, until it is fixed

## 0.8.0 (2026-11-03)

Scale, reports, attachments. No index schema change.

- **`doltap audit --report` / `wiki_audit report=true`.** Writes the audit as markdown to `wiki/_meta/reports/<date>.md` and commits it like a stats file (newest 12 kept, `--keep <n>`), so the weekly pass can compare with last week's. Reports are not pages: index, search and lint skip `_meta`. Deprecate, merge and delete still need a human decision
- **Writes no longer stall the HTTP server while waiting for the lock.** MCP write tools (`wiki_upsert`, `wiki_patch_section`, `wiki_set_meta`, `wiki_verify`, `wiki_deprecate`, `wiki_resolve_conflict`, `wiki_add_tag`, `wiki_sync`) now wait for the machine's write lock with `withWriteLockAsync`, which yields to the event loop instead of `Atomics.wait`; other clients' searches and reads answer meanwhile. Queued writes in one process run in arrival order; the timeout and its message are unchanged (30 s, configurable per server with `lockTimeoutMs`). The CLI keeps the synchronous lock
- **A key split across two lines is caught.** The secret filter also scans the page with line breaks between token characters removed, so a credential wrapped by an editor or a narrow terminal is reported as `secret (…, split across lines)`. Wrapped prose, lists and hyphenated line ends do not trigger it; placeholders stay exempt
- **Attachment policy.** Files a page needs live in `wiki/_assets/<page id>/<file>` and are linked with a relative markdown link; `doltap assets add <id> <file>` copies, commits and prints the link, `doltap assets` lists them with the pages that link each. Lint: `asset-missing` (error), `asset-orphan`, `asset-too-large` (2 MB), `asset-type` (warnings); text attachments are scanned for secrets like pages. Attachments are not pages: index and search skip `_assets`
- **Two wikis on one machine.** `doltap integrations install claude --name <server>` registers a second root under another MCP server name (`doltap-team`); `integrations uninstall claude --name <server>` removes only that registration. READMEs explain `--root` / `DOLTAP_ROOT` switching
- **Scale check at five thousand pages.** `DOLTAP_BENCH=1 npx vitest run test/bench.test.ts` (packages/core) generates 5,000 pages and reports full reindex, no-op and incremental reindex, search latency and lint time; numbers in docs/BENCH.md

## 0.7.1 (2026-11-02)

Secret filter fixes from the MCP/security review.

- **More formats caught.** Tailscale auth keys (`tskey-…`), Slack webhook URLs, Azure `AccountKey=…`, the Doltap connector URL with an uppercase token, the bare 64-hex path token after a slash, and unquoted credential assignments of 10 or more characters that mix letters and digits (was 16)
- **Fewer false positives.** A match that is documentation is ignored: the AWS docs key `AKIA…EXAMPLE`, `YOUR_TOKEN_HERE`, `xxxx` fillers, `<angle placeholders>`, ellipses; and an `sk-` match without a digit (`sk-learn-…` prose) is not a key. One such string no longer blocks every later patch to its page
- **Atomic token creation.** Two HTTP server processes starting together on one root now share one token; the second reads the first one's file instead of writing its own
- **An explicit root must be a wiki.** `--root` or `DOLTAP_ROOT` pointing at a directory without `wiki/` is now an error instead of a silent fallback to `~/.doltap` (a throwaway directory could otherwise land writes, tokens or test data in the real wiki; found the hard way by a test in this release)
- Not changed: a key split across two lines still passes; a write waiting for the lock still blocks the HTTP server for up to 30 s (0.8)

## 0.7.0 (2026-11-02)

Content lifecycle: validity follows what a page depends on, not the calendar.

- **`review_by`.** Optional frontmatter date on `howto/` and `reference/` pages (`doltap add|meta --review-by <days|date|none>`, `review_by` on `wiki_upsert` / `wiki_set_meta`), set by the author from the page's volatility. Lint warns (`review-due`) once it passes; `wiki_get` returns `review_due: true`. The howto and reference templates carry the placeholder
- **Re-verification.** `wiki_verify` / `doltap verify` on a page that is already verified records a re-check instead of refusing: `verified_on`, `verified_by` and `review_by` move forward (an explicit `--review-by`, else the previous interval), the evidence is appended, the body and `updated` stay. Commit action `re-verify`
- **Audit.** `stale` is gone; `unreviewed` lists volatile pages whose `review_by` passed or, without one, with no re-check within the category window (reference 180 days, howto 365; `--review-days` overrides). `unreferenced` is a discoverability check, not a deprecation list. `decisions/` and `projects/` never appear in an age-based list. JSON entries carry `category`, `reviewBy`, `verifiedOn`
- **Ranking.** The recency factor is now a ×1.05 lift for pages created or verified in the last 30 days (keyed on `verified_on`); the ×0.95 / ×0.9 penalties for age are removed; decisions and projects get no recency effect. A correct page that nobody needed to edit no longer sinks below a churned one
- Index schema 3 (rebuilt automatically); PROTOCOL gains a "Lifecycle" section (`doltap upgrade --diff` shows it)
- Breaking for scripts: `doltap audit --stale-days` → `--review-days`, `wiki_audit.stale_days` → `review_days`, report field `stale` → `unreviewed`

## 0.6.0 (2026-10-29)

Clients and access control.

- **More agent clients.** `doltap integrations install codex|cursor|gemini` writes the `doltap` server into the client's user-level config (`~/.codex/config.toml`, `~/.cursor/mcp.json`, `~/.gemini/settings.json`), stdio with the clone or `--remote <url>` for the always-on endpoint, and appends the Doltap section to `~/.codex/AGENTS.md` / `~/.gemini/GEMINI.md` (Cursor gets the text to paste into User Rules). `install generic` prints the JSON for any other MCP client. `integrations status` and `doctor` report every client; `uninstall <client>` removes the entry
- **MCP sessions over HTTP.** A client that initializes gets an `Mcp-Session-Id` and keeps one server for the conversation; its writes carry `[session:<client>/<id>]`, so "the session that created a page cannot verify it" now means that conversation, not the whole day. Requests without a session id are still served statelessly with `<client>@<day>`. Idle sessions close after 2 hours
- **Client token expiry.** `doltap serve client add <name> --expires <days|date>`, `client extend <name> --expires …|never`; `client list` shows the days left; an expired token answers 404; `doctor` warns a week ahead
- **Call log.** The HTTP server appends one line per request to `.doltap/logs/http-calls.log` (time, client, method, tool, status, duration; never arguments or tokens; rotated with the other logs). `doltap serve calls [--since 7] [-n 20]` summarises per client and tool
- **Background push in the HTTP server.** A write returns as soon as its commit is made; the push runs as a child process a moment later (`DOLTAP_DEFER_PUSH=0` restores synchronous pushes). A rejected push pulls and retries; a commit made during a push is pushed by the next pass. The scheduler's sync still covers a server that died before pushing
- Per-category write scope and OAuth 2.1 were evaluated and left out (see docs/ROADMAP.md)

## 0.5.0 (2026-10-28)

Search quality: the first result is what the wiki is worth.

- **Ranking beyond bm25.** The FTS5 score is scaled by small multipliers: verified ×1.1 (deprecated ×0.5 and always last), updated within 30 days ×1.05 / older than a year ×0.9, and up to ×1.15 when the query terms appear in the title. The multipliers decide near-ties and never override a clear text match. `score`, `bm25` and `boost` are returned per hit
- **Search log and misses.** Every search is recorded in the per-machine index (query, caller, ids returned; pruned after 180 days; never committed). `doltap audit` pairs each search with the page the same caller opened within 15 minutes and lists the queries whose answer was not the first hit ("search misses"), with the rank it had
- **Golden query set.** `doltap golden [file]` runs `wiki/_meta/golden.json` (`[{query, expect, note?}]`) and exits 1 when a query's page is not first. The tool repository keeps its own 23-query set under test as a regression suite for ranking changes
- Embedding search was evaluated and deferred (see docs/ROADMAP.md)

## 0.4.1 (2026-10-28)

- **Fix: a `##` section now includes its `###` sub-sections.** `wiki_get` / `doltap get -s <heading>` returned an empty string for a section whose body started with a sub-heading, and `wiki_patch_section` only replaced the text before the first sub-heading. A section runs until the next heading at its own level or higher; a `###` heading can still be read and patched on its own

## 0.4.0 (2026-10-28)

Operability: the checks the maintenance routine did by hand are commands now.

- **`doltap doctor`**: one read-only run of every health check with `--json` and exit 1 on failures: git state (branch, identity, unpushed commits, uncommitted pages, conflict copies), scheduler and HTTP service (with a `/healthz` probe; `--healthz <url>` probes the public endpoint too), pull age against the scheduled interval, `tags.yaml`, lint, index consistency, session trailers on recent writes, token file modes and client names, shipped config drift, log sizes and `sync.err`, Node line, and the Claude Code integration (skill copy, instruction section, MCP registration). `--no-services` and `--quiet` for scripts
- **`doltap upgrade`**: compares the wiki with the skeleton shipped in the installed version. `--apply` appends missing `.gitignore` / `.gitattributes` lines (the `merge=union` rule for old wikis) and replaces Obsidian config and page templates in one commit; `PROTOCOL.md` and `tags.yaml` differences are shown with `--diff` for a manual merge; example pages are never touched
- **`wiki_history` / `doltap history <id>`**: the commits that changed a page, newest first, with action, host, agent, session and note (verify evidence, deprecate reason)
- **`doltap integrations status`**: whether the installed skill, instruction section and MCP registration match this version
- **Write latency cap.** One pull or push never waits longer than `DOLTAP_REMOTE_TIMEOUT_MS` (default 15 s). After the remote is found unreachable, writes skip the push for `DOLTAP_AUTO_PULL_MINUTES` and report `push deferred`; `doltap sync` (the scheduler) always retries, and any successful pull or push clears the backoff
- Logs in `.doltap/logs/` are rotated by `sync` once they pass 1 MB (copy-truncate, three generations kept); `serve status` reports host, port and pid
- Fixes for audit items left unverified in 0.3.1: `resolve --take conflict` restores a page the upstream deleted from its conflict copy; hub refresh and stats publishing refuse a detached HEAD; `sync` reports `pushed: true` when the hub refresh commit is what got pushed; a CRLF `tags.yaml` is rewritten as LF without duplicating groups

## 0.3.1 (2026-10-27)

Fixes from the 0.3.0 independent audits (security and core).

- **Security: symlinked page files are no longer read.** A `wiki/<category>/<slug>.md` that is a symbolic link (planted through the shared git remote) used to be returned by `wiki_get` and indexed by search, which exposed any file on the service host, including `.doltap/http-token`, to read-only token holders. Reads and the index skip symlinks; `lint` reports them as `symlink` errors
- **`wiki_verify` self-promotion guard now works by default.** Nothing set a session id before, so the "session that created the page cannot verify it" rule never fired. The stdio MCP server now gets a session id per process, the HTTP server one per client and day, and the CLI takes `CLAUDE_CODE_SESSION_ID` when `DOLTAP_SESSION` is unset. `wiki_upsert`, `wiki_set_meta`, `doltap add` and `doltap meta` refuse `confidence: verified`; only verify promotes
- **tags.yaml can no longer be broken by `wiki_add_tag`.** Descriptions are YAML-quoted (a leading backtick, `@`, `[`, quote or `*` used to make the file unparsable on every clone), group headers with trailing comments are recognised, the result is re-parsed before it is written, and duplicate keys left by a `merge=union` of the same tag added on two machines are tolerated and cleaned up on the next edit. `tags remove` works with any indentation and refuses when the tag survived
- Git: a pull or push killed by its timeout is classified as `offline` (the write stops retrying instead of blocking for minutes); `[remote rejected]`, hook and protected-branch refusals are `remoteError`; the write lock is only treated as stale when its owner process is gone, so a long push cannot have its lock stolen
- `wiki_resolve_conflict` / `doltap resolve`: accepts `base_rev`, handles a conflict copy that was never committed (left by an autostash conflict), and refuses `take: conflict` when more than one copy exists instead of silently dropping one
- The `rev` returned by a write is the on-disk rev when the written page is itself a hub whose list was regenerated
- Lint warns (`replaced-by-deprecated`) when `replaced_by` points at a page that is deprecated itself
- Commit trailers (`[host:]`, `[agent:]`, `[session:]`) are sanitised; HTTP client names must be kebab-case or the client is ignored

## 0.3.0 (2026-10-27)

- **`wiki_deprecate` / `doltap deprecate`**: sets `confidence: deprecated` and `replaced_by`, adds a banner at the top of the body, updates the hub. The replacement must exist. Lint now fails a deprecated page without a replacement; search and get return `replaced_by`
- **`wiki_verify` / `doltap verify`**: promotion needs evidence (appended to `sources`), records `verified_by` and `verified_on`, and refuses the session that created the page. `wiki_set_meta` and `wiki_upsert` no longer accept `verified`
- **`wiki_resolve_conflict` / `doltap resolve`**: write the merged body (or keep the conflict copy with `take: conflict`), delete the `*.conflict-<host>.md` copies and commit. `wiki_get` lists `conflict_copies`
- **Tags**: `wiki_add_tag` / `doltap tags add|remove` edit `_meta/tags.yaml` (comments and groups kept); `tag-unknown` suggests the closest tag; `audit` reports unused tags; `tags.yaml` merges with `merge=union` so concurrent additions never conflict (add the line to `.gitattributes` of existing wikis)
- **Named HTTP client tokens**: `doltap serve client add <name> [--read-only]` issues a token whose commits carry `[agent:<name>]`; read-only tokens get an error from every write tool. Stored in `.doltap/http-clients.json` (0600), picked up without restarting the service
- Writes refuse a detached HEAD instead of orphaning the commit
- Sync reports distinguish `offline` (network) from `remoteError` (authentication, permissions, wrong URL, missing repository), so a revoked token no longer looks like a flaky network

## 0.2.0 (2026-10-27)

- **Optimistic concurrency.** Every page read carries a `rev` (`wiki_get`, `doltap get`). `wiki_upsert`, `wiki_patch_section` and `wiki_set_meta` (CLI `--base-rev`) refuse a write as `stale` when the page changed since that rev, instead of silently overwriting another machine's edit
- **`wiki_upsert` no longer replaces an existing page by accident.** An existing id is refused unless `replace: true` (CLI `--replace`); edits go through patch/set_meta
- **Search falls back gracefully.** Stopwords are dropped, non-ASCII words are kept, every-term matches come first, and when they are scarce pages matching at least half of the terms follow, ranked by how many they contain (`matched` in the result). Category hubs are excluded unless `include_hubs`; the tag filter is applied in SQL so filtered searches no longer miss hits
- **One malformed page no longer breaks every command.** Reindex skips it and reports it (`frontmatter-invalid` in lint, `broken_pages` in sync). A UTF-8 BOM is tolerated, and frontmatter is read with the failsafe YAML schema so `title: 1.10` is no longer rewritten as `1.1` by the next patch
- **Hub "Manual list" sections are generated** from the index on every write and sync (sorted by id, deprecated pages marked, summary changes reflected). Hand edits are overwritten; the hub intro text is kept
- **`wiki_patch_section` targets the `##` heading** even when a `###` with the same name comes first, leaves blank lines elsewhere in the page (code blocks) untouched, keeps leading indentation, refuses an unknown heading with the list of existing ones unless `create: true` (CLI `--create`), and errors on ambiguous headings
- The MCP server sends `instructions` (search first, confidence semantics, edit by section with base_rev, no secrets, English), so claude.ai connectors that never read `wiki://protocol` still get the rules
- Skeleton protocol and hubs describe the generated lists and the replace/base_rev rules

## 0.1.2 (2026-10-26)

Security fixes for the remote endpoint; update and re-run `doltap serve install` (and `doltap schedule install`).

- **Page ids are validated before any file access** (`PAGE_ID_RE`: `/`-separated segments of letters, digits, `-`, `_`). Previously an id such as `howto/../../x` could read or write files outside `wiki/`, through the CLI and every MCP tool. MCP schemas now reject such ids up front as well
- **Writes are serialized** with a lock file in `.doltap/` (CLI, MCP server and scheduler on the same clone wait for each other) and SQLite opens with a busy timeout. Concurrent writers used to fail with "database is locked", drop hub entries and interleave commits
- **The HTTP server** caps request bodies at 2 MiB (413), accepts only loopback, the bind host and `*.ts.net` as `Host` (421; extend with `DOLTAP_HTTP_ALLOWED_HOSTS`), compares the path token in constant time, and returns generic error messages (details go to the service log)
- **The CLI no longer prints the HTTP token**: `serve install` shows `<token>` unless `--show-url`; `serve token --rotate --quiet` rotates silently; `integrations install claude --remote` masks the URL in its output and reads it from `DOLTAP_REMOTE_URL` when the value is omitted; the token file is chmod 600 on every write and created before the service is installed
- `DOLTAP_NO_SYNC=1` is honoured by the CLI again (it was overridden by the default of `--no-sync`, so "local only" writes were pushed)
- Lint catches more secret formats: Doltap's own connector URL (`/<64 hex>/mcp`), `github_pat_`, Google `AIza`, GitLab `glpat-`, Stripe `sk_live_`, `npm_`, `hf_`, `Authorization: Bearer …`, and unquoted `KEY=value` assignments; `sk-ant-` keys are reported as anthropic-key
- A failed auto-pull is not retried on every read any more; reads back off for `DOLTAP_AUTO_PULL_MINUTES` after an attempt, and git error messages mask `user:password@` in remote URLs
- launchd entries use a stable Node path when one resolves to the running binary (`/opt/homebrew/opt/node@<major>/bin/node` instead of the Cellar path that `brew upgrade` removes), XML-escape every value, and the HTTP service gets a `ThrottleInterval`; crontab lines quote their paths
- Skeleton `PROTOCOL.md`: the classification table lists every required section (`Used in`, `Details`), and the secrets rule now says to record where a secret lives and how to load it, matching the skill and the MCP tool descriptions
- Projects are directories: `projects/<name>/_index` is the overview (template sections required) and `projects/<name>/<topic>` pages are free-form; new pages are listed in the nearest `_index` (topic pages in the project hub, project hubs in `projects/_index`); project hubs now appear in `list`, `audit` and the generated index
- The projects template no longer contains placeholder wikilinks, which made `doltap add projects/<id>` without a body fail lint
- `doltap --version` reads the version from package.json instead of a hardcoded string (0.1.1 reports 0.1.0)

## 0.1.1 (2026-10-22)

- Scheduler entries (launchd, crontab) now run the JS entry through the absolute Node binary, so Node installed via nvm works for the periodic sync and the HTTP service
- `doltap init --new` no longer persists the placeholder git identity; it only signs the initial commit with it and tells you to set a real one
- `doltap integrations install claude` prints the wiki root it will register and, in `--dry-run`, the implicit removal of an existing registration
- Search snippets mark matches with `**` instead of `[ ]`, which collided with wikilinks and paths
- `docs/SETUP-FOR-AGENTS.md`: setup instructions an agent can follow end to end (rehearsed)

## 0.1.0 (2026-10-21)

First public release.

- Markdown + git wiki with five categories (howto, patterns, reference, decisions, projects), per-category templates, protocol and tag vocabulary; opens as an Obsidian vault
- `doltap` CLI: init (`--new` scaffold or `--repo` clone), search (SQLite FTS5 via `node:sqlite`), get, list, related, add, patch, meta, lint, sync, reindex, audit, schedule, serve, integrations
- `doltap-mcp`: 11 MCP tools and 3 resources over stdio or Streamable HTTP (path-token protected)
- Every write runs pull --rebase, lint, commit, push; conflicts are kept as `<id>.conflict-<host>.md`; offline writes push on the next sync
- Per-machine read statistics and `doltap audit` for stale, unreferenced and lingering-draft pages
- Periodic sync and always-on HTTP service via launchd (macOS), crontab (Linux) or Task Scheduler (Windows)
- `doltap integrations install claude` sets up the skill, global instruction and MCP registration for Claude Code
