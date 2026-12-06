# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0] - 2026-12-06

### Added

- Optional task ledger in the CLI: `task add`, `task check`, `task list`, `task done`, `task force`, `task rm`, and `task report`. A task passes only when its check command exits `0`; forced tasks keep their reason.
- Task ledger tools in the OpenCode plugin and MCP server: add, list, check, report, and manual done. Force and remove remain CLI-only.
- Auto-capture hooks for Claude Code, Codex CLI, and Gemini CLI: `beans-memory hook` stores prompts and edited paths, then injects recent note titles at session start.
- `memory_projects` and `memory_backup` tools; project listing aggregates all four tables.
- `beans-memory backup` writes a consistent SQLite snapshot under the private backup directory; `beans-memory import` merges a snapshot insert-only with dry-run default, safety backup, and opt-in prompts/tasks.
- `beans-memory install` writes those hooks for `--claude`, `--codex`, and `--gemini` while preserving existing settings and hooks, installs the Codex skill under `~/.agents/skills`, and adds the database folder to Codex's sandbox writable roots.
- Directory-based project identity. The project key combines the folder name with a short hash of its absolute path, so same-named repositories no longer share notes.
- Automatic migration of session rows from the old basename project key to the directory key, plus a first-open claim for legacy rows when the opened folder is the only owner of that name.

### Security

- Redact JWTs, private-key blocks, credentials embedded in URLs, and `Basic` / `Token` authorization headers from captured prompts.

### Fixed

- Keep note deduplication hashes consistent after a project migration.
- Bound task check output to the last 4000 characters without losing the command's real exit code, and terminate background children left holding the output pipes.
- Set SQLite busy timeout before switching WAL, retry busy opens, and check schema version before any DDL.
- Import observations by project-aware identity, count skipped rows, and reject unknown task statuses.
- Escape note titles and project keys before injecting session context.
- Redact Authorization values inside JSON payloads.
- Run plugin task checks in the OpenCode project directory by default.
- Restrict agent-created task checks to the project directory.
- Write installer files atomically, handle commented Codex sandbox headers, and use Windows-compatible hook quoting.
- Add `backup list`, `backup prune --keep`, and `doctor` with recent hook-error logging.
- Reject symlinked backup directories before writing or pruning snapshots.
- Keep `doctor` and import dry-run read-only, including no legacy database copy or project migration.
- Handle quoted/spaced Codex TOML sandbox headers and fall back to manual instructions for unrecognized forms.
- Add project aliases: `project link`, `project unlink`, and `project list`; memory reads, context, and stats follow aliases.
- Rebuild the FTS index when opening a version-0 database.
- Show `MEMORY_PROJECT` and resolved project in `doctor`.
- Persist an explicit project per directory with `project use/reset/overrides`; CLI, plugin, MCP, and hooks resolve through the same stored override.
- Make the task ledger follow project aliases and store new alias-written tasks under the canonical project.
- Add `install --uninstall` for managed hooks, MCP entries, config blocks, the OpenCode loader, and the Codex sandbox writable root. Uninstall preserves unrelated handlers and pre-existing MCP entries.
- Reject symlinked backup and pre-import directories before listing or pruning.
- Use a custom `MEMORY_DB` path for hook commands, MCP config, and the Codex sandbox writable root; create the directory during install and remove the writable root during uninstall.
- Add `backup prune --include-pre-import` and open import sources in a read snapshot.
- Import project aliases by default and project overrides only with `--with-overrides` when the directory still exists. Aliases that would create a project cycle are skipped, and import starts with `BEGIN IMMEDIATE` so a concurrent alias cannot land between validation and insert.
- Let `doctor` and `stats` read legacy databases that lack the `prompts`, `sessions`, or `tasks` tables.
- Re-running install replaces managed hook commands when `MEMORY_DB` changes instead of adding duplicate hooks, and updates an existing managed Gemini MCP entry.
- Embed a custom `MEMORY_DB` fallback in the managed OpenCode loader so the plugin, hooks, and MCP do not split across two databases.
- Record Codex sandbox writable roots in the managed block, remove only roots the installer added, and parse quoted roots without splitting paths that contain commas. Uninstall no longer depends on the current `MEMORY_DB`; if `writable_roots` cannot be parsed, it keeps the managed block and reports manual cleanup. It also reports the Claude `mcp remove` command.

### Documentation

- Document the task ledger, new project keys, migration behavior, and expanded prompt redaction.

## [0.1.10] - 2026-12-02

### Changed

- Rank search results by title and file-path matches above body matches.
- Skip rewriting a session's file list when an edit adds no new path.
- Declare behavior annotations on every MCP tool so hosts can warn before calls.

### Documentation

- Add the M8ven verified badge.
- Require relevant file paths in note-writing skill guidance.

## [0.1.9] - 2026-11-30

### Documentation

- Rewrite the README opening around the problem, add a save-and-recall example, and collapse secondary install targets.
- Add an architecture diagram, a terminal demo GIF, and a test results section.
- Document Linux and Windows CI coverage.

## [0.1.8] - 2026-11-30

### Fixed

- Close the legacy database when the migration copy fails, avoiding a leaked file handle on Windows.
- Shut down the MCP server when stdin closes instead of waiting for a process signal.
- Ship `SECURITY.md` in the npm package.

### Tests

- Run typecheck and tests on Linux and Windows in CI.
- Fix path, home directory, and process shutdown assumptions that failed on Windows.

### Documentation

- Add the test workflow badge.
- Note that Windows is covered by CI.

## [0.1.7] - 2026-11-30

### Added

- Publish npm releases from GitHub Actions with provenance attestations.

### Documentation

- Add contributing guide, code of conduct, issue templates, and pull request template.
- Add package author metadata.

## [0.1.6] - 2026-11-28

### Security

- Redact imported prompts and session summaries before storing them.
- Scrub previously imported unsanitized prompts and summaries, including duplicate sanitized and raw rows.

### Fixed

- Continue importing after null prompt bodies, malformed rows, and invalid timestamps.
- Accept numeric and ISO timestamp values; reject empty, null, or invalid `createdAt` with a clear error.
- Prevent dry-run importers from creating a database.
- Ignore malformed session file payloads instead of throwing.
- Fall back to safe limits for non-finite and out-of-range limits.

### Tests

- Add coverage for every file in `src/`, including plugin hooks, CLI/MCP/importer entrypoints, rehash, prompt redaction, and artifact/schema validation.

### Documentation

- Remove the misleading coverage badge.
- Document OpenCode 2 or any stdio MCP client as supported.
- Document that Windows is implemented but not tested on a real Windows machine, with issue and pull request links.

## [0.1.5] - 2026-11-28

### Added

- `beans-memory install` with targets for OpenCode, Claude Code, Codex, Gemini CLI, and Hermes Agent.
- `beans-memory-mcp` binary.
- Windows-safe permission handling and cross-platform path support.

### Deprecated

- npm `0.1.5` is deprecated due to import and redaction bugs. Use `0.1.6` or newer.

## [0.1.4] - 2026-11-26

### Changed

- Branding update for the wordmark and icon. No functional changes.
