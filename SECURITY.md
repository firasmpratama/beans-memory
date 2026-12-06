# Security Policy

## Supported versions

Only the latest commit on `main` receives security fixes.

## Reporting a vulnerability

Use GitHub private vulnerability reporting:

https://github.com/firasmpratama/beans-memory/security/advisories/new

Do not open a public issue for a vulnerability.

Please include:

- the affected commit or version
- steps to reproduce
- the impact (data exposure, code execution, denial of service)
- any suggested fix, if you have one

## Scope

This project stores prompts and notes in a local SQLite database and exposes them through an MCP server, an OpenCode plugin, and a CLI. Areas of interest:

- secret leakage in captured prompts or saved notes
- SQL or FTS5 query injection through search input
- path handling through the `--db` and `--files` arguments
- shell execution through a task `--check` command
- MCP JSON-RPC protocol handling
- unsafe defaults for database file permissions

## Data handling

- The database is local by default. No telemetry, no outbound network calls.
- Captured prompts are redacted for common secret patterns on a best-effort basis. Redaction is not a guarantee.
- Task check commands run arbitrary shell commands with the user's privileges. Add only commands you trust.
- Backups contain every project, prompt, note, and task. Files are mode `0600`; the agent backup tool does not accept a destination path.
- `install --codex` adds the database folder to Codex's `sandbox_workspace_write.writable_roots` so hooks can write. That folder also contains backups; remove the entry if you do not want Codex to have write access there.
- Treat imported backups as untrusted input. Imported notes can appear in future context, and imported tasks can contain `check_cmd`. Import is CLI-only, dry-run by default, and prompts/tasks are opt-in.
- Do not store credentials, tokens, or `.env` contents in notes.

## Response

This is a personal project maintained in spare time. Reports are handled on a best-effort basis, typically with an acknowledgement within 7 days. Please allow time for a fix before public disclosure.
