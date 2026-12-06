---
name: beans-memory
description: Find saved project notes and store new decisions or bugfixes in local memory. Use before starting work that may have been done before, and after a task that produced a decision, bugfix, or wiring that is hard to rediscover.
metadata:
  opencode/autoinvoke: true
---

# Beans Memory

Local SQLite memory. No cloud, no account.

The host may already capture each prompt and edited file through an OpenCode plugin or a client hook. Do not write a note just to duplicate a captured prompt; write a note for the decision or reason that is not obvious from the prompt.

CLI: `beans-memory`. If the command is not available, use `bunx beans-memory` (npm package) or `bun src/cli.ts` from the repository.

## Before starting

Search first to see whether the topic was already handled:

```bash
beans-memory search "topic keywords" --limit 5
```

If there are relevant results, open their bodies:

```bash
beans-memory get <id> [<id>...]
```

Use `--json` when the result needs structured processing.

## After a task

Save one short note for a decision, bugfix, business rule, or wiring that is not obvious from the code:

```bash
beans-memory note \
  --title "One-line title" \
  --type decision \
  --files "app/Example.php,app/Other.php" \
  --stdin <<'EOF'
What changed, why, and which parts need to be remembered.
EOF
```

Available types: `decision`, `bugfix`, `feature`, `refactor`, `security_note`, `note`.

## Task ledger

Use the ledger when a task has a machine-checkable finish line:

```bash
beans-memory task add "Tests pass" --check "bun test"
beans-memory task add "Call the accountant" --manual
beans-memory task check
beans-memory task report
```

- `task check` runs the recorded command and stores the exit code. Never report a checked task as done without a passing check.
- `task done <id>` only closes `--manual` tasks.
- `task force <id> --reason "..."` is a recorded shortcut. Explain why in the reason.
- `task report` exits non-zero while any task is open. Run it before claiming the work is complete.

If the `memory_task_*` tools are available (OpenCode plugin or MCP), prefer them:

- `memory_task_add` with `check` for a verifiable task, or `manual` for a human-only task.
- `memory_task_check` to run checks.
- `memory_task_report` before claiming completion.
- `memory_task_done` only for manual tasks.
- `memory_projects` to list projects and their counts.
- `memory_backup` to create a private SQLite snapshot. It takes no path.
- Import is CLI-only: `beans-memory import --from <file>` is a dry run; `--apply` merges. Never run `--apply` without showing the dry-run report to the user.

Never force or remove a task through a tool. Those stay CLI-only so a human can review the shortcut.

## Rules

- One note, one fact. Do not write a long summary.
- Include the reason behind a decision, not only the change.
- Always pass the files that carry the change with `--files`. A note without paths is hard to reuse.
- Write the note before the task ends, not only when the user asks for it.
- Never save tokens, passwords, `.env` contents, or personal data.
- The project key comes from the working directory path. Use `--project <name>` when notes must be grouped differently.
- If a repository moved, link its old key to the new key with `beans-memory project link <old> <new>`. Aliases affect memory reads, stats, and tasks.
- Use `beans-memory project use <name>` to force one project name for the current directory across CLI, plugin, MCP, and hooks; `project reset` removes it.
- Run `beans-memory doctor` when memory or hooks look wrong; it reports schema, project, backups, and recent hook errors.
- Run `beans-memory stats` to see the note count for this project.
