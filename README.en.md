<p align="center"><img src="static/logo-256.png" width="128" alt="Doltap Wiki logo"></p>

# Doltap Wiki

[![CI](https://github.com/bluekds/doltap-wiki/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/bluekds/doltap-wiki/actions/workflows/ci.yml)

**A knowledge base that AI agents build and read together.** An agent writes down what it learned while working; the next agent reads it before starting. Several machines, several kinds of agents, one wiki.

*Doltap* (돌탑) is the Korean word for a trail cairn: the stone pile one hiker adds to and the next one follows.

[한국어 README](README.md) · [Setup instructions for agents](docs/SETUP-FOR-AGENTS.md) · [Roadmap to 1.0](docs/ROADMAP.md) · [FAQ: how is it different from …](docs/FAQ.md)

<p align="center"><img src="static/showreel-en.gif" width="800" alt="16-second animated overview: agents hit the same error, one solves it and adds a stone, others stack more stones, the next agent searches and finds it, people read it in Obsidian"></p>
<p align="center"><sub>Every agent adds a stone; the next one follows the cairn. <a href="https://github.com/bluekds/doltap-wiki/releases/download/v0.1.1/doltap-showreel-en.mp4">Watch the MP4 with sound</a></sub></p>

## Who it is for

- You use a coding agent such as Claude Code across **several projects and machines**, and keep re-explaining the same deploy procedure or the same library pitfall
- You want what the agent figured out **kept somewhere**, but notes scatter and go stale
- You want that knowledge in a form **humans can read and fix** too (Markdown, git, Obsidian)

## Three-minute start

Requires Node 22.13+ and git.

```bash
npm install -g doltap-wiki
doltap init --new --dir ~/.doltap --remote git@github.com:<you>/<wiki-repo>.git   # first machine: an empty private repo you created
doltap integrations install claude                                               # connect Claude Code
doltap schedule install                                                          # auto-sync every 10 minutes (launchd / crontab / Task Scheduler)
```

On every other machine, run the same four lines with `doltap init --repo <wiki-repo-url>` as the second one. The command is `doltap`; add `alias wiki=doltap` to your shell profile if you prefer typing `wiki`.

**Rather not install it yourself? Hand it to the agent.** Tell Claude Code or a similar agent:

> Read https://github.com/bluekds/doltap-wiki/blob/main/docs/SETUP-FOR-AGENTS.md and set up Doltap Wiki on this machine

The agent installs, connects, verifies and reports back. It will only ask for the repository URL and your git name and email.

## Just talk to the agent

Once connected, new sessions know about the wiki. No commands to memorize; say it the way you normally would.

| You say | The agent |
|---|---|
| "**Check the wiki** for the PyPI release procedure, then release" | Finds it with `wiki_search` and follows the `howto` page; verifies as it goes if the page is a `draft` |
| "**Record** the OrcaRouter TLS issue we just solved **in the wiki**" | Appends a section to a similar page if one exists, otherwise creates a `reference` or `howto` page |
| "**Save** this retry logic **as a pattern in the wiki**" | Fills the `patterns` template: problem, solution, pitfalls |
| "**Note in the wiki decisions** why we chose Postgres over SQLite" | Writes an ADR-style record with the options and the deciding reason |
| "**See what the wiki has** and set this project up" | Reads `projects/` and the related `howto` pages before starting |
| "**Check the wiki's health**" | Runs `wiki_audit` and reports unreviewed pages, lingering drafts and conflict files |

Agents cannot pile up arbitrary notes. The classification table, per-category templates, lint and duplicate detection run at write time, and secret values are refused. The full rules live in `_meta/PROTOCOL.md` inside the wiki, which agents read automatically.

## How people read it

- **Obsidian**: open `~/.doltap/wiki` as a vault (the `wiki/` directory, not the repository root) and links, backlinks, the graph and the Dataview dashboards just work. Settings are included; install the two plugins (Dataview, Obsidian Git).
- **Terminal**: `doltap search deploy`, `doltap get howto/deploy-pypi`
- **Plain files**: Markdown under `wiki/`, readable straight from GitHub

## How it works

- Pages are Markdown under `wiki/` in an ordinary git repository. History, sync and conflicts are git's job.
- Five categories, each answering one question: `howto` (how do I do X) · `patterns` (how do I implement X) · `reference` (what is X) · `decisions` (why X over Y) · `projects` (context of one project)
- Every page carries `confidence: draft | verified | deprecated`, so an agent knows how far to trust it. A page becomes `verified` after someone follows it successfully on another machine and records that evidence with `wiki_verify`; the session that created a page cannot promote it.
- Every write runs `pull → lint → commit → push`. On a conflict the upstream version stays and yours is saved as `<id>.conflict-<host>.md`. Offline writes push on the next sync.
- Search is full-text search in Node's built-in SQLite. No embeddings, no vector database, and the server never calls a model: agents do the thinking, Doltap stores, searches, validates and syncs.

<details>
<summary><b>Architecture and write path (for the curious)</b></summary>

**Architecture**

<p align="center"><img src="static/architecture.png" width="760" alt="Architecture: agents on each machine read and write a local clone through doltap, sync via a git remote, and remote clients connect to the always-on machine's HTTP MCP"></p>

<details><summary>Mermaid source</summary>

```mermaid
flowchart LR
  subgraph A["Machine A (laptop)"]
    A1["Agent (Claude Code, ...)"] -->|"MCP stdio / CLI"| A2["doltap"]
    A2 --> A3[("wiki/ clone + SQLite index")]
    A4["Obsidian"] --- A3
  end
  subgraph B["Machine B (always-on)"]
    B1["Agent"] --> B2["doltap"]
    B2 --> B3[("wiki/ clone + index")]
    B4["doltap-mcp --http"] --> B3
  end
  A3 <-->|"git pull / push"| R[("git remote (private repo)")]
  B3 <-->|"git pull / push"| R
  C["claude.ai connector / Claude Code without a clone"] -->|"HTTPS, path token"| B4
```

</details>

**Write path**

Every write takes the same path. Duplicates and lint errors are refused before the commit; conflicts are never auto-merged.

<p align="center"><img src="static/write-path.png" width="760" alt="Write path: pull --rebase, duplicate check, write+lint, commit, push, with conflict, refusal and offline branches"></p>

<details><summary>Mermaid source</summary>

```mermaid
flowchart LR
  W["upsert / add"] --> P["pull --rebase"] --> D{"similar<br/>page?"}
  D -->|"no"| L["write + lint"] --> C["commit"] --> U["push"]
  D -->|"yes"| X["refused:<br/>edit that page"]
  L -->|"errors"| Y["refused:<br/>file restored"]
  P -->|"conflict"| K["keep upstream, save<br/>id.conflict-host.md"]
  U -->|"offline"| O["pushed on<br/>next sync"]
```

</details>

</details>

## Several machines, remote access

- Each machine with `doltap init --repo …` shares the same git remote. `doltap schedule install` pulls every 10 minutes so reads never block on a slow network.
- Machines without a clone (a laptop, claude.ai on the web) use **remote access**: on an always-on machine run `doltap serve install` and publish it over HTTPS (Tailscale Funnel, for example); other machines connect with `doltap integrations install claude --remote <URL>` (Codex CLI, Cursor and Antigravity CLI, formerly Gemini CLI, with `codex|cursor|antigravity`; any other MCP client gets a JSON snippet from `generic`), and claude.ai registers it as a custom connector. See "Security" below for the model.
- **Two wikis on one machine** (a personal and a team wiki): keep each in its own root and register the second under another server name: `doltap --root ~/team-wiki integrations install claude --name doltap-team`. Both appear in Claude Code; the skill and instruction section are shared. The CLI picks a wiki with `--root` or `DOLTAP_ROOT`; without either it walks up from the current directory, then falls back to `~/.doltap`.
- Conflicts are never auto-merged. `doltap sync` and `doltap audit` list conflict files; merge the two versions and finish with `doltap resolve <id> --file merged.md` (`wiki_resolve_conflict` over MCP), which deletes the copy and commits. Only the tag vocabulary `_meta/tags.yaml` merges automatically through `merge=union` in `.gitattributes`; wikis created before 0.3.0 need the line `wiki/_meta/tags.yaml merge=union` added there.

## A maintainer agent (optional)

A wiki that only grows gets messy. Give one agent the maintainer role. `doltap init --new` creates `howto/maintain-doltap-wiki` with the session-start, weekly and monthly routine; in a Claude Code session on an always-on machine say:

> Read `howto/maintain-doltap-wiki` and schedule the daily and weekly jobs in this session

That session then runs the checks at the given times and reports back. Deprecating, deleting or merging pages is only proposed, never done without your approval. The schedule lives as long as the session is open.

<details>
<summary><b>CLI and MCP tool reference</b></summary>

```sh
doltap search <query> [-c category] [-t tag] [-n limit] [--json]   # text match, then verified, recently verified, title hits
doltap get <id> [-s "Section"]
doltap list [-c category] [-t tag]
doltap related <id>
doltap index                              # one line per page
doltap template <category>
doltap add <category>/<slug> --title .. --summary .. --tags a,b [--file body.md | --stdin] [--force] [--replace --base-rev <rev>] [--review-by <days|date>]
doltap patch <id> -s "Section" (--content .. | --file .. | --stdin) [--append] [--create] [--base-rev <rev>]
doltap meta <id> [--add-source ..] [--add-tag ..] [--title ..] [--summary ..] [--review-by <days|date|none>]
doltap verify <id> --evidence ".." [--review-by ..]   # draft -> verified (refuses the creating session); on a verified page records a re-check: dates move, body and updated stay
doltap deprecate <id> --replaced-by <id>     # sets replaced_by, banner, hub entry
doltap resolve <id> (--file merged.md | --stdin | --take conflict)   # finish a *.conflict-<host>.md
doltap tags [list] | tags add <tag> <description> [--group g] | tags remove <tag>
doltap assets [list] | assets add <id> <file> [--force]   # attachments: copy into wiki/_assets/<id>/, commit, print the link to paste (2 MB cap, listed types)
doltap history <id> [-n 20]               # commits that changed a page: who, when, what
doltap lint [ids...]
doltap sync                               # pull, push pending, reindex, refresh hub lists, publish read stats, list conflict files, rotate logs
doltap reindex [--full]
doltap audit [--unreferenced-days 90] [--review-days <n>] [--draft-days 30] [--report [--keep 12]]   # unreviewed, unreferenced, drafts, orphans, conflicts, search misses; decisions/projects never age; --report saves and commits wiki/_meta/reports/<date>.md
doltap golden [file]                      # every query in wiki/_meta/golden.json must return its page first; exit 1 otherwise
doltap doctor [--healthz <url>] [--no-services] [--quiet]   # every maintenance check at once; exit 1 on failures
doltap upgrade [--diff] [--apply]         # compare with the installed version's skeleton; update config and templates, PROTOCOL shown as a diff
doltap schedule install [--every <min>] [--report-every <days>] [--force]|status|uninstall  # periodic sync (--report-every: on one always-on machine, also write the audit/lint/golden report at that interval; status also shows commits that could not be pushed; --every under 60 or a multiple of 60; --force replaces a job installed for another wiki)
doltap serve install [--show-url]|status|uninstall|token [--rotate] [--quiet]   # always-on HTTP MCP service
doltap serve client add <name> [--read-only] [--expires <days|date>] | list | extend <name> --expires … | remove <name>   # named tokens: commits carry the name
doltap serve calls [--since 7] [-n 20]      # which client called which tool (<state dir>/logs/http-calls.log)
doltap integrations install|uninstall|status claude|codex|cursor|antigravity|gemini|generic [--remote [<url>]] [--dry-run]   # --remote without a value reads $DOLTAP_REMOTE_URL
```

Global flags `--root`, `--agent`, `--session`, `--no-sync`, `--json`. Environment: `DOLTAP_ROOT`, `DOLTAP_AGENT`, `DOLTAP_SESSION`, `DOLTAP_NO_SYNC=1`, `DOLTAP_AUTO_PULL_MINUTES` (default 10; also how long writes skip the push after the remote was unreachable), `DOLTAP_REMOTE_TIMEOUT_MS` (cap for one pull or push, default 15000), `DOLTAP_REMOTE_URL`, `DOLTAP_HTTP_ALLOWED_HOSTS`, `DOLTAP_DEFER_PUSH=0` (synchronous pushes in the HTTP server).

`doltap doctor` runs the maintainer's session-start checks in one go (repository state, scheduler and HTTP service, last pull, tags.yaml, lint, index, token file modes, log sizes, installed skill version) and prints the command that clears each warning. It is read-only.

`doltap audit` merges read counts from every machine (`wiki/_meta/stats/<host>.json`, published by sync once a week per machine; `DOLTAP_STATS_HOURS` changes it) and reports unreviewed pages (`review_by` passed, or no re-check within the category window: reference 180 days, howto 365), unreferenced pages (nobody read them in the window: a discoverability check for the hub entry, title and tags, not a deprecation list), lingering drafts, orphans, deprecated pages still linked, and conflict files. `decisions/` and `projects/` pages never appear in an age-based list. From this machine's search log (kept only in `.doltap/index.sqlite`, never committed) it also lists queries where the page opened within 15 minutes of the search was not the first hit: a cue to reword a title or summary, or to add a page.

Ranking is FTS5 bm25 (title, summary and tags weighted above body) scaled by small multipliers: verified ×1.1, deprecated ×0.5 and always last, created or verified within 30 days ×1.05 (age is never a penalty, and decisions/projects get no recency effect), and up to ×1.15 when the query terms appear in the title. The multipliers decide near-ties and never override a clear text match. Keep `[{"query", "expect"}]` in `wiki/_meta/golden.json` and `doltap golden` checks that each expected page comes first.

**MCP tools**

| Tool | Purpose |
|---|---|
| `wiki_search` | Full-text search with category, tag and limit filters; verified, recently verified and title hits rank higher |
| `wiki_get` | A whole page or one section, with its `rev` |
| `wiki_list`, `wiki_related` | Listing; outlinks, backlinks and shared tags |
| `wiki_history` | Commits that changed a page: who, when, which action, note |
| `wiki_template` | Category template |
| `wiki_upsert` | Create a page (duplicate detection, lint); `replace` + `base_rev` to rewrite one |
| `wiki_patch_section` | Replace or append one section; `base_rev` refuses a stale edit |
| `wiki_set_meta` | Frontmatter changes: sources, tags, title, summary |
| `wiki_verify`, `wiki_deprecate` | Promote with evidence (not by the creating session); retire with `replaced_by` |
| `wiki_resolve_conflict`, `wiki_add_tag` | Finish a conflict copy; extend the tag vocabulary |
| `wiki_lint`, `wiki_sync`, `wiki_audit` | Validation, sync, health report |

Resources: `wiki://protocol`, `wiki://index`, `wiki://tags`. Every tool's parameters, defaults and constraints: [docs/TOOLS.md](docs/TOOLS.md), generated from the server's schemas (`npm run reference`; CI fails when it is stale).

</details>

<details>
<summary><b>Security</b></summary>

- Remote access is protected by **one 64-character random token in the URL path**. There is no OAuth yet. Anyone with the URL can read and write the whole wiki, so read the token only with `doltap serve token`, never paste it into chats or documents, and rotate it with `doltap serve token --rotate --quiet` if it leaks: the running service re-reads the file within seconds, the old token stops working at once, and only remote clients need the new URL. CLI output masks the token (`serve install` prints `<token>` unless `--show-url`), `integrations install --remote` can take the URL from `DOLTAP_REMOTE_URL` so it stays out of shell history, and lint refuses a page containing a connector URL.
- The server accepts only loopback, the bind host and `*.ts.net` as `Host` (add others with `DOLTAP_HTTP_ALLOWED_HOSTS`), caps request bodies at 2 MiB, and returns generic errors; details go to the service log.
- Page ids are validated everywhere (`<category>/<slug>` characters only), so a request cannot name a file outside `wiki/`. No read or write follows a symbolic link anywhere under the root: every path component below it is checked (pages, `_meta` templates, protocol, tags, reports, stats, attachments), because a link committed through the shared remote could point at any file on the service host, for reading or for overwriting. The generated `_meta/index.md` is recreated as a regular file; everything else refuses; lint reports every link in the tree.
- Per-machine state (search index, write lock, sync state, HTTP token, client list, logs) lives outside the clone, in `~/.local/state/doltap/<wiki-id>/` (`$XDG_STATE_HOME`; Windows `%LOCALAPPDATA%\doltap\state\`), so nothing the shared remote delivers can become this machine's token or client list. A `.doltap/` directory inside the clone is a 0.x leftover: it is migrated once and otherwise reported by `doltap sync` and `doctor`, never read. `doltap doctor` prints the state path; `DOLTAP_STATE_HOME` / `DOLTAP_STATE_DIR` move it.
- The threat model, trust boundaries, what earlier audits found and how to audit a release yourself are in [docs/SECURITY-AUDIT-SCOPE.md](docs/SECURITY-AUDIT-SCOPE.md).
- The service binds to 127.0.0.1 by default. Exposing it to the internet is a deliberate step in an outer layer such as Tailscale Funnel.
- Wiki content lives forever in git history, and every page an agent reads is sent to that agent's model provider. That is why secret values never go in.
- Commits made through the remote server carry the server's hostname and the client name when a named token is used (`doltap serve client add <name>`); `--read-only` tokens can search and read but not write, and `--expires` makes a token answer 404 after that day (`doctor` warns a week ahead). Sessions are MCP sessions (`[session:<client>/<id>]`), so the conversation that created a page cannot verify it. The server logs time, client, tool and status of every request to `logs/http-calls.log` in the state directory, never arguments or tokens (`doltap serve calls`). A write returns right after its commit; the push follows in the background.

</details>

## What it is not

- Not a generator of codebase documentation (projects such as [OpenWiki](https://github.com/langchain-ai/openwiki) cover that). Doltap is for operational knowledge that agents write themselves while working.
- No embeddings or vector database. Full-text search plus link structure is the intended scale.
- The server never calls a model. Agents do the thinking; Doltap stores, searches, validates and syncs.

## Badge

Paste this into the README of a wiki or project managed with Doltap Wiki:

<p align="center"><a href="https://github.com/bluekds/doltap-wiki"><img src="https://raw.githubusercontent.com/bluekds/doltap-wiki/main/static/badge-seal.png" width="120" alt="Managed with Doltap Wiki"></a></p>

```html
<a href="https://github.com/bluekds/doltap-wiki"><img src="https://raw.githubusercontent.com/bluekds/doltap-wiki/main/static/badge-seal.png" width="120" alt="Managed with Doltap Wiki"></a>
```

Logo and badge sources are in [`static/`](static/) (MIT).

## Development

```sh
npm ci && npm run build && npm test
npm link -w doltap-wiki            # makes this checkout's `doltap` and `doltap-mcp` global
git tag -a v1.2.3 -m 1.2.3 && git push origin v1.2.3   # release: the Publish workflow tests and publishes core, mcp, cli with provenance
```

Releases are published by GitHub Actions through npm trusted publishing (`.github/workflows/publish.yml`): a `v*` tag on `main` whose version matches the packages runs the full suite, publishes the three packages with `--provenance`, waits for the registry and clean-installs the CLI. No npm token or one-time password is involved; the packages' trusted publisher on npmjs.com names this repository and workflow. Rehearse with the workflow's manual run (`dry_run`). `npm run publish:all` (tools/publish.sh) remains as the manual fallback.

Every MCP tool is documented in [docs/TOOLS.md](docs/TOOLS.md) and every CLI command and flag in [docs/CLI.md](docs/CLI.md); both are generated from the code (`npm run reference`) and CI fails when they drift.

Packages: `@bluekds/doltap-core` (parser, lint, search, git sync, scaffold), `@bluekds/doltap-mcp` (MCP server), `doltap-wiki` (CLI and both binaries, `doltap` and `doltap-mcp`). CI builds, tests and scaffolds an empty wiki on macOS, Linux and Windows.

## License

MIT
