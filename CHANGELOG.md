# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [Unreleased]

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
