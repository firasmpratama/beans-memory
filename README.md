<p align="center">
  <img src="docs/wordmark.svg" alt="beans-memory" width="520">
</p>

<p align="center">
  Your coding agent forgets every decision when the session ends.<br>
  beans-memory gives it a local notebook it can search next time.<br>
  SQLite + FTS5. One file. No daemon, no cloud, no API key.
</p>

<p align="center">
  <a href="https://github.com/firasmpratama/beans-memory/tags"><img src="https://img.shields.io/github/v/tag/firasmpratama/beans-memory" alt="Latest tag"></a>
  <a href="https://www.npmjs.com/package/beans-memory"><img src="https://img.shields.io/npm/v/beans-memory" alt="npm version"></a>
  <a href="https://github.com/firasmpratama/beans-memory/actions/workflows/test.yml"><img src="https://github.com/firasmpratama/beans-memory/actions/workflows/test.yml/badge.svg?branch=main" alt="Test status"></a>
  <a href="https://m8ven.ai/mcp/firasmpratama/beans-memory?s=readme"><img src="https://m8ven.ai/badge/mcp/firasmpratama/beans-memory?variant=verified" alt="M8ven Verified"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/firasmpratama/beans-memory" alt="License: MIT"></a>
  <a href="https://github.com/firasmpratama/beans-memory/stargazers"><img src="https://img.shields.io/github/stars/firasmpratama/beans-memory" alt="GitHub stars"></a>
  <img src="https://img.shields.io/github/last-commit/firasmpratama/beans-memory" alt="Last commit">
  <img src="https://img.shields.io/badge/Bun-%3E%3D1.2-000000?logo=bun&logoColor=white" alt="Bun 1.2+">
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey" alt="Platforms">
</p>

<p align="center">
  English | <a href="README.id.md">Bahasa Indonesia</a>
</p>

The agent can save notes while it works, search them later, and gets a small index injected at the start of each session. It can also keep a small task ledger whose `done` status comes from a check command's exit code. OpenCode captures prompts through its plugin; Claude Code, Codex CLI, and Gemini CLI use lifecycle hooks.

<p align="center">
  <img src="assets/demo.gif" alt="Terminal demo: save a note, search it, then show memory stats" width="820">
</p>

**Remember the decision, not the transcript.**

```
session 1   memory_note    "use provenance publish for releases"  -> #12
session 2   memory_search  "publish"                              -> #12 hit
```

The agent writes the summary itself, so memory costs no extra model calls. Search uses SQLite FTS5 and BM25: no embeddings, no API key. Everything lives in one SQLite file, with no daemon and no telemetry.

## Install

Requires [Bun 1.2+](https://bun.sh). macOS, Linux, and Windows are supported.

OpenCode, two commands:

```bash
bun add -g beans-memory
beans-memory install
```

Restart OpenCode after the first install.

<details>
<summary>Claude Code, Codex, Gemini CLI, Hermes, or manual targets</summary>

`install` copies the shared skill for OpenCode, Claude Code, Codex, and Hermes. It configures MCP for the clients it detects: Codex, Gemini CLI, and Hermes. Pick targets explicitly when needed:

```bash
beans-memory install --claude --codex --gemini --hermes
beans-memory install --all
beans-memory install --dry-run
beans-memory install --uninstall
```

`uninstall` removes managed blocks, hook commands, MCP entries written by the installer, and the managed OpenCode loader. Claude MCP is registered by the printed manual command, so run `claude mcp remove beans_memory` after uninstall. Shared skills and user hooks are left in place.

Existing configs are never replaced blindly. If a target config already defines `beans-memory` without the managed block, the installer leaves it untouched and prints the snippet to add by hand.

</details>

To run from source instead, see [Quick start from source](#quick-start-from-source).

## How it works

<p align="center">
  <img src="assets/architecture.svg" alt="Architecture: OpenCode plugin, MCP server, and CLI share one Bun core that reads and writes a local SQLite file with FTS5 search" width="820">
</p>

- **Plugin** captures user prompts, records files touched by edit/write tools, and injects the 8 most recent note titles once per session.
- **Hooks** do the same for Claude Code, Codex CLI, and Gemini CLI; every hook call fails open so the host agent keeps working.
- **Tools** let the agent write and search durable notes. Summaries are written by the agent itself, so no extra model call and no background worker.
- **Task ledger** stores tasks and check exit codes in the same database; CLI plus safe plugin/MCP tools, with `force`/`rm` CLI-only.
- **MCP** exposes the same store to any MCP client (Claude Desktop, Cursor, scripts).
- **Search** uses SQLite FTS5: AND first, OR as fallback, ranked with BM25.
- Everything fails open. If the database or plugin breaks, OpenCode keeps working without memory.

## Requirements

- One supported client:
  - OpenCode 2 to use the plugin (hooks and in-process tools).
  - Any stdio MCP client to use the MCP server: Claude Code, Codex, Gemini CLI, Hermes Agent, or another client.
- Bun 1.2+ for the CLI, MCP server, installer, importers, and tests. The OpenCode plugin runs inside OpenCode's bundled Bun.
  - `curl -fsSL https://bun.sh/install | bash` on macOS/Linux, or `powershell -c "irm bun.sh/install.ps1 | iex"` on Windows.
- macOS, Linux, or Windows.

### Platform status

- macOS: tested locally.
- Linux: tested in CI on GitHub Actions (`ubuntu-latest`).
- Windows: tested in CI on GitHub Actions (`windows-latest`), not yet on a physical Windows machine.

If Windows or Linux breaks, open an issue: https://github.com/firasmpratama/beans-memory/issues. If you can fix it, send a pull request (merge request): https://github.com/firasmpratama/beans-memory/pulls.

## Quick start from source

Use this when you want to run the code from disk. For a normal install, use npm above.

```bash
git clone https://github.com/firasmpratama/beans-memory ~/tools/beans-memory
cd ~/tools/beans-memory
./install.sh
```

`install.sh` runs on macOS and Linux. On Windows, run `bun src/cli.ts install --opencode` from the repository instead.

Then restart OpenCode and ask the agent to call `memory_stats`. On a fresh install it returns zero notes.

The installer writes the plugin loader, creates the `beans-memory` CLI launcher when Bun is available, and installs the skill. It does not edit `opencode.json` and does not start a service.

No git? Download the source archive from the Releases page, unpack it anywhere permanent, and run `./install.sh` there.

### Manual install

<details>
<summary>Prefer to wire it yourself, or the script failed?</summary>

1. Get the code somewhere permanent:

```bash
git clone https://github.com/firasmpratama/beans-memory ~/tools/beans-memory
cd ~/tools/beans-memory
bun test   # optional, requires Bun; uses a temporary database
```

2. Create the OpenCode loader:

```bash
mkdir -p ~/.config/opencode/plugins/memory
```

`~/.config/opencode/plugins/memory/index.ts`:

```ts
import { pathToFileURL } from "node:url";

const ENTRY = "/absolute/path/to/beans-memory/src/plugin.ts";

const noop = {
  id: "memory",
  async setup() {
    return () => {};
  },
};

let plugin: unknown = noop;

try {
  const loaded = await import(pathToFileURL(ENTRY).href);
  if (loaded?.default?.setup) plugin = loaded.default;
} catch (error) {
  console.error("[memory] plugin not loaded:", error);
}

export default plugin;
```

Replace `ENTRY` with the real path. Keep the fallback: if the code is on an external drive that is not mounted, OpenCode still starts with memory disabled instead of failing.

The directory name and file name are free-form. OpenCode loads any `.ts` file under `~/.config/opencode/plugins/`.

3. Restart OpenCode.

4. Verify. Ask the agent to call `memory_stats`. On a fresh install it returns zero notes. If the tool is missing, see Troubleshooting.

Check the loader itself without OpenCode, if Bun is installed:

```bash
bun -e 'import("/absolute/path/to/beans-memory/src/plugin.ts").then((m) => console.log(typeof m.default.setup))'
```

It should print `function`. A path or import error here will also break the plugin in OpenCode.

</details>

## Use

Tools registered by the plugin:

| Tool | Purpose |
|---|---|
| `memory_note` | Save a note: title, body, type, files, concepts |
| `memory_search` | Full-text search, returns compact rows with ids |
| `memory_get` | Full bodies by id |
| `memory_stats` | Counts and last note date |
| `memory_task_add` | Add a task with a check command or as manual |
| `memory_task_list` | List tasks and their status |
| `memory_task_check` | Run pending/failed checks |
| `memory_task_report` | Done/open summary; do not claim done while open |
| `memory_task_done` | Close a manual task only |
| `memory_projects` | List projects with note/prompt/session/task counts |
| `memory_backup` | Create a private SQLite snapshot; no path argument |

Suggested workflow for the agent: call `memory_note` after a task that produced a decision, bugfix, or non-obvious wiring discovery. Search first with `memory_search`, then fetch only the rows you need with `memory_get`.

Guided by `AGENTS.md`, the agent should keep notes short: what changed, why, and which files matter.

## MCP server (optional)

After `bun add -g beans-memory`, the server is also available as `beans-memory-mcp` on PATH. For clients that accept a command array:

```jsonc
{ "command": ["beans-memory-mcp"] }
```

For clients that cannot load the plugin:

```jsonc
{
  "mcp": {
    "servers": {
      "beans_memory": {
        "type": "local",
        "command": ["/absolute/path/to/bun", "/absolute/path/to/beans-memory/src/mcp.ts"]
      }
    }
  }
}
```

- The server speaks JSON-RPC over stdio, one message per line.
- Tools: `memory_search`, `memory_get`, `memory_note`, `memory_stats`, `memory_projects`, `memory_backup`, and `memory_task_add`, `memory_task_list`, `memory_task_check`, `memory_task_report`, `memory_task_done`.
- Database selection: `MEMORY_DB`, otherwise `~/.local/share/beans-memory/memory.db`.
- Project name: `MEMORY_PROJECT`, otherwise a stable directory key such as `api#1a2b3c4d`.

Claude Desktop example:

```json
{
  "mcpServers": {
    "beans-memory": {
      "command": "/absolute/path/to/bun",
      "args": ["/absolute/path/to/beans-memory/src/mcp.ts"],
      "env": { "MEMORY_DB": "/Users/you/.local/share/beans-memory/memory.db" }
    }
  }
}
```

## CLI and skill (optional)

The same store is available without any tool registration. Install the CLI globally from npm, then register the plugin and skill once:

```bash
bun add -g beans-memory
beans-memory install
beans-memory stats
```

Or run it from the repository:

```bash
bun src/cli.ts search "query" --limit 5
bun src/cli.ts get 12 13
bun src/cli.ts note --title "Title" --type decision --body "What changed and why"
bun src/cli.ts note --title "Title" --stdin <<'EOF'
Multi-line body.
EOF
bun src/cli.ts recent --limit 5
bun src/cli.ts stats
bun src/cli.ts projects
```

Flags: `--limit`, `--type`, `--files a,b`, `--concepts x,y`, `--json`, `--db <path>`, `--project <name>`.

Install a launcher on PATH:

```bash
printf '#!/bin/sh\nexec /ABSOLUTE/PATH/TO/bun /ABSOLUTE/PATH/TO/beans-memory/src/cli.ts "$@"\n' \
  > ~/.local/bin/beans-memory
chmod +x ~/.local/bin/beans-memory
```

The skill in `skills/beans-memory/SKILL.md` teaches the agent when to run those commands. Copy it to `~/.claude/skills/beans-memory/SKILL.md`; OpenCode and Claude Code both read that directory.

When the skill is the only path you want, set `MEMORY_TOOLS=off` before starting OpenCode. Plugin hooks still capture prompts and inject context; the plugin tools are not registered.

## Auto-capture hooks

OpenCode uses its plugin. `beans-memory install` writes lifecycle hooks for Claude Code, Codex CLI, and Gemini CLI:

| Client | Hook file | Events |
|---|---|---|
| Claude Code | `~/.claude/settings.json` | `SessionStart`, `UserPromptSubmit`, `PostToolUse` |
| Codex CLI | `~/.codex/hooks.json` | `SessionStart`, `UserPromptSubmit`, `PostToolUse` |
| Gemini CLI | `~/.gemini/settings.json` | `SessionStart`, `BeforeAgent`, `AfterTool` |

```bash
beans-memory install --claude --codex --gemini
```

Each hook calls `beans-memory hook --client ... --event ...`, which:

- stores the user prompt with the same redaction as the OpenCode plugin;
- records paths from edit/write tools;
- injects the recent note titles at session start.

Codex requires you to review and trust the new hook in `/hooks`. The installer also adds the beans-memory database folder to Codex's `sandbox_workspace_write.writable_roots`, otherwise the sandbox blocks the hook from opening SQLite. That folder contains backups too; remove the writable root if you do not want Codex to write there. Desktop clients without prompt hooks, such as Claude Desktop, can use the MCP tools but cannot auto-capture prompts.

## Task ledger (optional)

A task becomes `passed` only when its check command exits `0`. The ledger is available through the CLI, plugin, and MCP; `force` and `rm` are CLI-only.

```bash
beans-memory task add "Tests pass" --check "bun test"
beans-memory task add "Call the accountant" --manual
beans-memory task check
beans-memory task report
```

- `check` runs in the directory recorded when the task was added.
- `task done <id>` closes a `--manual` task. A checked task must be rechecked or forced.
- `task force <id> --reason "..."` marks a task `forced` and keeps the reason visible.
- `report` exits non-zero while any task is still open.
- Check commands run with your user privileges. A passing check proves exit `0`, not that the work is correct.

The same five task tools are exposed by the plugin and MCP server: add, list, check, report, and manual done. `force` and `rm` stay CLI-only so an agent cannot bypass verification or delete history.

## Other agents

The MCP server works with any client that speaks stdio MCP. Every agent on the same machine shares one database, so a note saved from Claude Code is visible in Codex, Gemini CLI, and OpenCode.

`beans-memory install --all` writes these configs automatically when the key is absent or when the managed block exists. If `MEMORY_DB` is set, the installer writes the resolved path into hook commands and MCP config, and the OpenCode loader falls back to that path when the environment variable is absent. Re-run install after changing the path. The ready-to-copy files in `examples/` are for manual setup; replace `/ABSOLUTE/PATH/TO/` with real paths first.

### Claude Code

```bash
claude mcp add --scope user --transport stdio beans_memory -- \
  /ABSOLUTE/PATH/TO/bun /ABSOLUTE/PATH/TO/beans-memory/src/mcp.ts
```

Or copy `examples/claude-code.mcp.json` to `.mcp.json` at the project root for a project-scoped server that the whole team can share.

Tool names are prefixed: `mcp__beans_memory__memory_search`.

### Codex

Merge `examples/codex.config.toml` into `~/.codex/config.toml`. For a project-scoped server, use `.codex/config.toml` inside a trusted project instead.

### Gemini CLI

```bash
gemini mcp add -s user beans-memory \
  /ABSOLUTE/PATH/TO/bun /ABSOLUTE/PATH/TO/beans-memory/src/mcp.ts
```

Or merge `examples/gemini.settings.json` into `~/.gemini/settings.json`.

Keep the hyphen in the server name (`beans-memory`). Gemini builds tool names as `mcp_<server>_<tool>` and its policy parser splits on the first underscore, so an underscore in the server name breaks wildcard rules.

### Tell the agent to use it

Config alone only exposes tools. Append `examples/memory-instructions.md` to the agent instruction file: `CLAUDE.md`, `AGENTS.md`, or `GEMINI.md`.

## Data

Default location:

```
~/.local/share/beans-memory/memory.db
```

On Windows the same path resolves to `%USERPROFILE%\.local\share\beans-memory\memory.db`.

Override with `MEMORY_DB=/path/to/memory.db`. All projects share one file; the `project` column separates them. The project key combines the folder name with a short hash of its absolute path, so `~/work/api` and `~/personal/api` stay separate.

When a repository moves, link the old key to the new one instead of copying rows:

```bash
beans-memory project link <old-key> <new-key>
beans-memory project list
beans-memory project unlink <old-key>
```

Force one project name for the current directory, shared by CLI, plugin, MCP, and hooks:

```bash
beans-memory project use <name>
beans-memory project reset
beans-memory project overrides
```

Aliases affect memory search, recent notes, context, stats, and the task ledger.

Backup uses a consistent SQLite snapshot, not a raw file copy:

```bash
beans-memory backup
```

The file is written under `<db dir>/backups/`, mode `0600`. The agent tool `memory_backup` uses the same folder and never accepts a destination path.

```bash
beans-memory backup list
beans-memory backup prune --keep 5
beans-memory backup prune --keep 2 --include-pre-import
```

`prune` removes older manual/auto snapshots. `pre-import/` is only touched when `--include-pre-import` is passed.

Import a snapshot with a dry run first:

```bash
beans-memory import --from /path/to/backup.db
beans-memory import --from /path/to/backup.db --apply
```

Import is a one-way merge. It never deletes or replaces current rows. Before applying, it creates a safety backup under `backups/pre-import/`. Prompts and tasks are opt-in:

```bash
beans-memory import --from backup.db --with-prompts --with-tasks --apply
```

Project aliases are imported by default. Project overrides contain absolute paths, so they are imported only with `--with-overrides` and only when the directory still exists:

```bash
beans-memory import --from backup.db --with-overrides --apply
```

Task check commands are printed during the dry run but never executed by import. Import is CLI-only; it is not an MCP/plugin tool. See [SECURITY.md](SECURITY.md) before importing an untrusted backup.

Reset: stop OpenCode, delete the file, start again. The schema is recreated empty.

Timestamps are stored in UTC and displayed in local time.

## Import from claude-mem (optional)

If you have an old `~/.claude-mem/claude-mem.db`:

```bash
cd /path/to/beans-memory

# observations; discovery-type rows are skipped by default
bun src/import-claude-mem-db.ts --dry-run
bun src/import-claude-mem-db.ts

# session summaries and historical prompts
bun src/import-claude-mem-extras.ts --dry-run
bun src/import-claude-mem-extras.ts
```

Flags: `--source`, `--db`, `--project`, `--include-discovery`, `--dry-run`.

To migrate a database created by an older version of this project:

```bash
bun src/migrate-legacy-db.ts --from /old/memory.db
```

## Security

- Data stays on this machine. No network calls, no telemetry.
- Notes are stored as written. There is no secret redaction for notes. Do not save tokens, passwords, or `.env` contents into a note.
- Prompts captured automatically are redacted for common secret patterns: OpenAI/GitHub/AWS/Google API keys, Slack/Discord webhooks, JWTs, private-key blocks, credentials embedded in URLs, `Authorization` headers, and `password=` / `token:` style assignments. Redaction is best effort, not a guarantee, so still avoid pasting secrets into chat.
- Task check commands run arbitrary shell commands with your user privileges. Add only commands you would run yourself.
- A backup contains every project, prompt, note, and task. Files are written `0600`, and `memory_backup` never accepts a path from an agent.
- Treat an imported backup as untrusted input. Imported notes can enter future context, and imported tasks can carry `check_cmd`. Import is CLI-only, dry-run by default, and prompts/tasks are opt-in.
- The database is readable by any process running as your user. Treat it like a notes file, not a vault.
- File permissions are set to `0600` on macOS and Linux. On Windows the database inherits the ACL of the user profile.
- Report vulnerabilities through [GitHub private vulnerability reporting](https://github.com/firasmpratama/beans-memory/security/advisories/new), not a public issue. See [SECURITY.md](SECURITY.md) for what to include.

## Troubleshooting

Run `beans-memory doctor` first. It prints the database path, schema version, project counts, latest backup, and recent hook errors. It also reads older databases that lack the `prompts`, `sessions`, or `tasks` tables without failing.

- `memory_stats` is missing after restart: check the `ENTRY` path in the loader and run the `bun -e` check above. OpenCode logs loader errors to `~/.local/share/opencode/log/opencode.log`.
- Plugin silently does nothing: the loader caught an import error, usually because the code lives on an unmounted drive. Mount it and restart.
- `Cannot use import statement outside a module`: create `~/.config/opencode/plugins/package.json` with `{"type":"module"}`.
- `database is locked`: another process is writing. Close extra agents or wait; the database uses WAL with a 5 second busy timeout.
- Permission denied on the database: files are `0600` and the directory `0700` by design. Run as the user that created it.

## Limitations

- Keyword search only, no embeddings.
- No automatic summarization. Notes exist only when the agent writes them.
- Context injection is a short index (8 titles), not full bodies.
- Project identity is a directory key (folder name plus a short path hash). Old notes with no session are claimed when the folder name has no competing directory; the first folder with that name to open the database receives them. If the name was shared, they stay under the old basename key; `beans-memory projects` shows both, and `--project <old-key>` reads the old rows.
- The task ledger keeps the check status, not the full command output; only the last 4000 characters of output are stored.
- A passing check proves the command exited `0` for the current files. It does not prove the work is correct.
- Single user, single machine. No sync.
- SQLite is accessed by the plugin process and the MCP process. WAL mode plus a 5 second busy timeout handles that; heavy concurrent writes are not a design goal.

## Test results

Every push and pull request runs typecheck and tests on Linux and Windows.

| Check | Command | Coverage |
|-------|---------|----------|
| Typecheck | `bun run typecheck` | every file in `src/` |
| Tests | `bun test` | 168 tests across 21 files |
| Platform matrix | GitHub Actions | `ubuntu-latest`, `windows-latest` |

Status: [test workflow](https://github.com/firasmpratama/beans-memory/actions/workflows/test.yml). The count grows with new tests; run `bun test` for the current number.

## Development

Install the dev dependencies once, then use the scripts:

```bash
bun install
bun test
bun run typecheck
bun run test:coverage
```

Every file in `src/` has at least one test, including the CLI and script entrypoints. Run `bun test` for the current count.

`bun run test:coverage` uses Bun's in-process coverage. CLI, MCP, and importer tests spawn child processes, so those files do not appear in the coverage table. Treat the percentage as partial module coverage, not whole-project coverage.

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and review rules, and [CHANGELOG.md](CHANGELOG.md) for release history.

## Layout

```
assets/architecture.svg     architecture diagram used by the README
assets/demo.tape            VHS script that records assets/demo.gif
assets/demo.gif             terminal demo
src/db.ts                   schema, FTS5, migrations
src/hash.ts                 shared observation/content hash
src/project.ts              directory-based project key and legacy migration
src/context.ts              shared session context formatter
src/hooks.ts                Claude Code, Codex CLI, Gemini CLI hook handler
src/backup.ts               SQLite snapshot and private backup directory
src/import-backup.ts        dry-run/merge import from a SQLite snapshot
src/projects.ts             project counts across memory tables
src/admin-tools.ts          memory_projects and memory_backup tools
src/diagnostics.ts          hook error log and doctor support
src/tasks.ts                task ledger: checks, manual tasks, report
src/task-tools.ts           shared task tool schemas for plugin and MCP
src/repo.ts                 queries: sessions, prompts, observations, search
src/plugin.ts               OpenCode plugin: hooks and tools
src/mcp.ts                  MCP stdio server
src/cli.ts                  CLI for skill-based use
src/install.ts              multi-agent installer: opencode, claude, codex, gemini, hermes
src/time.ts                 UTC to local formatting
src/redact.ts               secret redaction for captured prompts
src/rehash.ts               one-time hash migration
src/redact-prompts.ts       redact existing prompt rows
src/import-claude-mem-db.ts import observations from claude-mem
src/import-claude-mem-extras.ts import summaries and prompts
src/migrate-legacy-db.ts    copy an older beans-memory database
skills/beans-memory/        agent skill for the CLI
test/                       bun test: repo, edges, project, hooks, tasks, backup/import, plugin, imports, installer, artifacts, rehash, time, MCP, CLI, redaction
```

## Uninstall

1. Remove `~/.config/opencode/plugins/memory/`.
2. Remove the `beans_memory` entry from `opencode.json` if you added it.
3. Delete `~/.local/share/beans-memory/` if you do not want to keep the notes.

## License

MIT. See [LICENSE](LICENSE).
