---
name: doltap
description: Use the shared wiki (Doltap Wiki; MCP tools wiki_search, wiki_get, wiki_upsert, wiki_patch_section, or the `doltap` CLI) to look up and record cross-project knowledge. Use before deploy/build/release/auth/retry/config work, when you need version-specific facts, when you wonder why something is done a certain way, and after solving a problem for the second time or finding an undocumented pitfall.
---

# Doltap

A knowledge base shared by every agent on every machine. Pages are Markdown under five categories: howto, patterns, reference, decisions, projects. The full rules are in the MCP resource `wiki://protocol` (or `doltap protocol` on the CLI); this skill is the short version.

## Read before you work

1. At the start of a task that is repetitive (deploy, build, release, environment setup) or cross-project (auth, retry, caching, logging, CLI scaffolding), call `wiki_search` with 2–4 keywords. Also search when you need a library's version-specific behavior or limits, or when you wonder "why is it done this way". Read `coverage` on the hits: high means this is the page; low on every hit means the wiki has nothing yet (write it once solved); a page you found only by another name for its subject should get that name added with `wiki_set_meta` `aliases`.
2. Read the `summary` and `confidence` of each hit. Open a page with `wiki_get`; pass `section` (e.g. `Pitfalls`, `Steps`, `Solution`) when you only need part of it.
3. Treat `confidence` as instructions: `verified` = follow it; `draft` = use as a hint and verify; `deprecated` = do not follow, open the page in `replaced_by` instead. `review_due: true` on `wiki_get` means the page's `review_by` date passed: its facts may have drifted, so re-check what you rely on.
4. Use `wiki_related` to move from one hit to adjacent pages when the first page is close but not exact.
5. Before relying on or rewriting a page whose age or author matters, `wiki_history` shows who changed it, when, and the evidence given at verification.

If a `draft` page turned out to be correct, promote it with `wiki_verify` and `evidence` saying what you did and what confirmed it. The session that created the page cannot verify it; that is expected. From the CLI a promotion needs a session id (`DOLTAP_SESSION` or `--session`). If a `verified` page with `review_due` still holds after you followed it, call `wiki_verify` again: that records the re-check (dates move, body stays). When you create a `howto` or `reference` page that depends on a tool version or an external service, pass `review_by` (days until it should be re-checked); decisions never need one.

## Write when it will save the next agent time

Write a page when any of these happened:

- You solved the same problem a second time
- You hit a pitfall that is missing from or contradicts official docs
- You wrote a procedure or code that applies to more than one project
- You made a technology choice whose rationale is not visible in the code
- An existing page is wrong or outdated

Do not write session logs, one-off debugging, anything obvious from code or docs, project-only source layout, or secret values (record where a secret lives and how to load it instead; internal hosts and URLs are fine).

Procedure:

1. Pick the category by the question the page answers: how do I do X → `howto`; how do I implement X → `patterns`; what is X → `reference`; why X instead of Y → `decisions`; one project's context → `projects/<name>`.
2. Prefer editing: if `wiki_search` finds the topic, use `wiki_patch_section` (mode `append` for a new pitfall, `replace` to correct a section; `create: true` only for a genuinely new heading). Pass the `rev` from `wiki_get` as `base_rev`; a `stale` refusal means someone else changed the page, so read it again. Only create when nothing fits. After a section edit, read the `review` in the result (the page's summary and headings): if the summary or another section now disagrees with what you wrote, fix it in the same session (`wiki_set_meta` for the summary).
3. To create: `wiki_template` for the category, fill every section (write `N/A` if one does not apply), then `wiki_upsert` with a `summary` under 200 characters that lets a reader decide without opening the page, 1–3 `tags` from `wiki://tags`, and `[[id]]` links to related pages. Default `confidence` is `draft`.
4. If `wiki_upsert` is refused with `similar`, edit the listed page instead, or pass `force: true` only when the topic is genuinely different. An existing id is refused too; rewriting a whole page needs `replace: true` plus `base_rev`.
5. If the result reports `conflicts`, read the page and its copy (`wiki_get` lists `conflict_copies`), merge them, and call `wiki_resolve_conflict` with the merged body (or `take: conflict`) and the page's `rev` as `base_rev`. To retire a page, `wiki_deprecate` with its replacement; to use a tag that does not exist yet, `wiki_add_tag` first.

All content is English. Writes are linted, committed, and pushed automatically.

## CLI fallback

When MCP tools are not available, the same operations exist as a CLI: `doltap search <q>`, `doltap get <id> [-s Section]`, `doltap template <cat>`, `doltap add <id> --title .. --summary .. --tags a,b --stdin`, `doltap patch <id> -s Section --content ..`, `doltap verify <id> --evidence ..`, `doltap deprecate <id> --replaced-by <id>`, `doltap resolve <id> --file merged.md`, `doltap tags add <tag> <description>`, `doltap assets add <id> <file>` (attach a file under `wiki/_assets/<id>/` and get the link to paste), `doltap history <id>`. Add `--json` for structured output. `doltap doctor` runs every health check when something seems off. Set `DOLTAP_AGENT=claude-code` so commits record the client.
