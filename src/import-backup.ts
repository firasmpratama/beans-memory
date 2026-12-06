import { Database } from "bun:sqlite";
import { statSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { createBackup } from "./backup";
import { SCHEMA_VERSION } from "./db";
import { observationHash } from "./hash";
import { migrateLegacyProjectsUnsafe } from "./project";
import { redactSecrets } from "./redact";
import { normalizeIsoDate } from "./time";
import { touchSessionFiles } from "./repo";

export type ImportOptions = {
  projects?: string[];
  withPrompts?: boolean;
  withTasks?: boolean;
  withOverrides?: boolean;
};

export type ImportCount = { inserted: number; skipped: number };

export type ImportReport = {
  source: string;
  safetyBackup: string | null;
  sessions: ImportCount;
  prompts: ImportCount;
  observations: ImportCount;
  tasks: ImportCount;
  aliases: ImportCount;
  overrides: ImportCount;
  skippedRows: number;
  warnings: string[];
};

type SessionRow = {
  id: string;
  project: string;
  directory: string | null;
  title: string | null;
  files: string;
  started_at: string;
  ended_at: string | null;
};

type PromptRow = {
  session_id: string;
  project: string;
  body: string;
  created_at: string;
  created_at_epoch: number;
};

type ObservationRow = {
  session_id: string | null;
  project: string;
  type: string;
  title: string;
  body: string;
  files: string;
  concepts: string;
  source: string;
  created_at: string;
  created_at_epoch: number;
};

type TaskRow = {
  project: string;
  title: string;
  check_cmd: string | null;
  manual: number;
  status: string;
  cwd: string;
  created_at: string;
  checked_at: string | null;
  check_output: string | null;
  force_reason: string | null;
};

type AliasRow = { alias: string; project: string; created_at: string };
type OverrideRow = { directory: string; project: string; updated_at: string };

export type ImportPlan = {
  source: string;
  schemaVersion: number;
  options: ImportOptions;
  sessions: SessionRow[];
  sessionMerges: SessionRow[];
  prompts: PromptRow[];
  observations: ObservationRow[];
  tasks: TaskRow[];
  aliases: AliasRow[];
  overrides: OverrideRow[];
  counts: {
    sessions: ImportCount;
    prompts: ImportCount;
    observations: ImportCount;
    tasks: ImportCount;
    aliases: ImportCount;
    overrides: ImportCount;
  };
  tasksToCheck: string[];
  skippedRows: number;
  warnings: string[];
};

function tableColumns(db: Database, table: string): string[] {
  return db
    .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
    .all()
    .map((row) => row.name);
}

function requireColumns(db: Database, table: string, required: string[]): void {
  const columns = tableColumns(db, table);
  if (columns.length === 0) throw new Error(`Backup tidak punya tabel ${table}`);
  const missing = required.filter((column) => !columns.includes(column));
  if (missing.length > 0) {
    throw new Error(`Tabel ${table} tidak lengkap: ${missing.join(", ")}`);
  }
}

function tableExists(db: Database, table: string): boolean {
  return Boolean(
    db
      .query<{ name: string }, [string]>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(table),
  );
}

function safeArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function iso(createdAt: unknown): { text: string; epoch: number } | null {
  const normalized = normalizeIsoDate(createdAt);
  if (!normalized) return null;
  return { text: normalized, epoch: new Date(normalized).getTime() };
}

function sameFile(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return resolve(a) === resolve(b);
  }
}

function createsAliasCycle(
  existing: Map<string, string>,
  alias: string,
  project: string,
): boolean {
  const seen = new Set<string>();
  let current = project;
  while (true) {
    if (current === alias || seen.has(current)) return true;
    seen.add(current);
    const next = existing.get(current);
    if (!next) return false;
    current = next;
  }
}

export function scanBackup(
  db: Database,
  dbPath: string,
  sourcePath: string,
  options: ImportOptions = {},
): ImportPlan {
  if (sameFile(dbPath, sourcePath)) throw new Error("Backup tidak boleh sama dengan database aktif");

  const source = new Database(sourcePath, { readonly: true });
  try {
    source.run("BEGIN");
    const integrity = source
      .query<{ quick_check: string }, []>("PRAGMA quick_check")
      .get();
    if (integrity?.quick_check !== "ok") throw new Error("Backup gagal quick_check");

    const schemaVersion =
      source.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
    if (schemaVersion > SCHEMA_VERSION) {
      throw new Error(`Backup memakai schema v${schemaVersion}, lebih baru dari v${SCHEMA_VERSION}`);
    }

    requireColumns(source, "observations", [
      "project",
      "type",
      "title",
      "body",
      "files",
      "concepts",
      "source",
      "created_at",
    ]);
    if (tableExists(source, "sessions")) {
      requireColumns(source, "sessions", [
        "id",
        "project",
        "directory",
        "title",
        "files",
        "started_at",
        "ended_at",
      ]);
    }
    if (tableExists(source, "prompts")) {
      requireColumns(source, "prompts", [
        "session_id",
        "project",
        "body",
        "created_at",
        "created_at_epoch",
      ]);
    }
    if (tableExists(source, "tasks")) {
      requireColumns(source, "tasks", [
        "project",
        "title",
        "check_cmd",
        "manual",
        "status",
        "cwd",
        "created_at",
        "checked_at",
        "check_output",
        "force_reason",
      ]);
    }
    if (tableExists(source, "project_aliases")) {
      requireColumns(source, "project_aliases", ["alias", "project", "created_at"]);
    }
    if (tableExists(source, "project_overrides")) {
      requireColumns(source, "project_overrides", ["directory", "project", "updated_at"]);
    }

    const projects = new Set((options.projects ?? []).filter(Boolean));
    const inScope = (project: string): boolean => projects.size === 0 || projects.has(project);
    const warnings: string[] = [];
    let skippedRows = 0;
    const skipped = {
      sessions: 0,
      prompts: 0,
      observations: 0,
      tasks: 0,
      aliases: 0,
      overrides: 0,
    };

    const targetSessions = tableExists(db, "sessions")
      ? new Set(db.query<{ id: string }, []>("SELECT id FROM sessions").all().map((row) => row.id))
      : new Set<string>();
    const targetPromptKeys = tableExists(db, "prompts")
      ? new Set(
          db
            .query<{ session_id: string; created_at_epoch: number }, []>(
              "SELECT session_id, created_at_epoch FROM prompts",
            )
            .all()
            .map((row) => JSON.stringify([row.session_id, row.created_at_epoch])),
        )
      : new Set<string>();
    const targetObservationHashes = tableExists(db, "observations")
      ? new Set(
          db
            .query<{ project: string; title: string; body: string }, []>(
              "SELECT project, title, coalesce(body, '') AS body FROM observations",
            )
            .all()
            .map((row) => observationHash(row.project, row.title, row.body)),
        )
      : new Set<string>();
    const targetTasks = tableExists(db, "tasks")
      ? new Set(
          db
            .query<{ cwd: string; created_at: string; title: string }, []>(
              "SELECT cwd, created_at, title FROM tasks",
            )
            .all()
            .map((row) => JSON.stringify([row.cwd, row.created_at, row.title])),
        )
      : new Set<string>();
    const targetAliases = tableExists(db, "project_aliases")
      ? new Map(
          db
            .query<{ alias: string; project: string }, []>(
              "SELECT alias, project FROM project_aliases",
            )
            .all()
            .map((row) => [row.alias, row.project] as const),
        )
      : new Map<string, string>();
    const targetOverrideDirectories = tableExists(db, "project_overrides")
      ? new Set(
          db
            .query<{ directory: string }, []>("SELECT directory FROM project_overrides")
            .all()
            .map((row) => row.directory),
        )
      : new Set<string>();

    const sessions: SessionRow[] = [];
    const sessionMerges: SessionRow[] = [];
    const prompts: PromptRow[] = [];
    const observations: ObservationRow[] = [];
    const tasks: TaskRow[] = [];
    const aliases: AliasRow[] = [];
    const overrides: OverrideRow[] = [];
    const tasksToCheck: string[] = [];

    if (tableExists(source, "sessions")) {
      const rows = source
        .query<SessionRow, []>(
          `SELECT id, project, directory, title, files, started_at, ended_at
           FROM sessions ORDER BY started_at`,
        )
        .all();
      for (const row of rows) {
        if (!inScope(row.project)) continue;
        if (targetSessions.has(row.id)) {
          sessionMerges.push(row);
          skipped.sessions += 1;
        } else {
          sessions.push(row);
        }
      }
    }

    if (options.withPrompts && tableExists(source, "prompts")) {
      const rows = source
        .query<PromptRow, []>(
          `SELECT session_id, project, body, created_at, created_at_epoch
           FROM prompts ORDER BY created_at_epoch`,
        )
        .all();
      for (const row of rows) {
        if (!inScope(row.project)) continue;
        const key = JSON.stringify([row.session_id, row.created_at_epoch]);
        if (targetPromptKeys.has(key)) {
          skipped.prompts += 1;
          continue;
        }
        const body = redactSecrets(row.body).trim().slice(0, 8000);
        if (!body) {
          skippedRows += 1;
          continue;
        }
        prompts.push({ ...row, body });
        targetPromptKeys.add(key);
      }
    }

    const observationRows = source
      .query<ObservationRow, []>(
        `SELECT session_id, project, type, title, coalesce(body, '') AS body,
                files, concepts, source, created_at
         FROM observations ORDER BY created_at_epoch, id`,
      )
      .all();
    for (const row of observationRows) {
      if (!inScope(row.project)) continue;
      if (!row.title.trim()) {
        skippedRows += 1;
        continue;
      }
      const created = iso(row.created_at);
      if (!created) {
        skippedRows += 1;
        continue;
      }
      const hash = observationHash(row.project, row.title, row.body);
      if (targetObservationHashes.has(hash)) {
        skipped.observations += 1;
        continue;
      }
      targetObservationHashes.add(hash);
      observations.push({
        ...row,
        title: row.title.trim().slice(0, 300),
        body: row.body.trim().slice(0, 20000),
        files: JSON.stringify(safeArray(row.files)),
        concepts: JSON.stringify(safeArray(row.concepts)),
        created_at: created.text,
        created_at_epoch: created.epoch,
      });
    }

    if (options.withTasks && tableExists(source, "tasks")) {
      const rows = source
        .query<TaskRow, []>(
          `SELECT project, title, check_cmd, manual, status, cwd, created_at,
                  checked_at, check_output, force_reason
           FROM tasks ORDER BY created_at`,
        )
        .all();
      for (const row of rows) {
        if (!inScope(row.project)) continue;
        if (!row.title.trim() || !row.cwd.trim() || !row.created_at.trim()) {
          skippedRows += 1;
          continue;
        }
        if (!["pending", "passed", "failed", "forced"].includes(row.status)) {
          skippedRows += 1;
          warnings.push(`Task ${row.title} dilewati: status tidak dikenal (${row.status})`);
          continue;
        }
        const title = row.title.trim().slice(0, 300);
        const key = JSON.stringify([row.cwd, row.created_at, title]);
        if (targetTasks.has(key)) {
          skipped.tasks += 1;
          continue;
        }
        targetTasks.add(key);
        tasks.push({ ...row, title });
        if (row.check_cmd) tasksToCheck.push(row.check_cmd);
      }
    }

    if (tableExists(source, "project_aliases")) {
      const rows = source
        .query<AliasRow, []>(
          "SELECT alias, project, created_at FROM project_aliases ORDER BY created_at, alias",
        )
        .all();
      for (const row of rows) {
        const alias = row.alias.trim();
        const project = row.project.trim();
        if (!alias || !project) {
          skippedRows += 1;
          continue;
        }
        if (!inScope(alias) && !inScope(project)) continue;
        if (targetAliases.has(alias)) {
          skipped.aliases += 1;
          continue;
        }
        if (createsAliasCycle(targetAliases, alias, project)) {
          skipped.aliases += 1;
          warnings.push(`Alias ${alias} dilewati: akan membuat siklus project`);
          continue;
        }
        targetAliases.set(alias, project);
        aliases.push({ ...row, alias, project });
      }
    }

    if (options.withOverrides && tableExists(source, "project_overrides")) {
      const rows = source
        .query<OverrideRow, []>(
          "SELECT directory, project, updated_at FROM project_overrides ORDER BY directory",
        )
        .all();
      for (const row of rows) {
        const directory = row.directory.trim();
        const project = row.project.trim();
        if (!directory || !project) {
          skippedRows += 1;
          continue;
        }
        if (!inScope(project)) continue;
        let isDirectory = false;
        try {
          isDirectory = statSync(directory).isDirectory();
        } catch {
          isDirectory = false;
        }
        if (!isDirectory) {
          skipped.overrides += 1;
          warnings.push(`Override ${directory} dilewati: direktori tidak ada`);
          continue;
        }
        const canonical = realpathSync.native(directory);
        if (targetOverrideDirectories.has(canonical)) {
          skipped.overrides += 1;
          continue;
        }
        targetOverrideDirectories.add(canonical);
        overrides.push({ ...row, directory: canonical, project });
      }
    }

    return {
      source: resolve(sourcePath),
      schemaVersion,
      options,
      sessions,
      sessionMerges,
      prompts,
      observations,
      tasks,
      aliases,
      overrides,
      counts: {
        sessions: { inserted: sessions.length, skipped: skipped.sessions },
        prompts: { inserted: prompts.length, skipped: skipped.prompts },
        observations: { inserted: observations.length, skipped: skipped.observations },
        tasks: { inserted: tasks.length, skipped: skipped.tasks },
        aliases: { inserted: aliases.length, skipped: skipped.aliases },
        overrides: { inserted: overrides.length, skipped: skipped.overrides },
      },
      tasksToCheck,
      skippedRows,
      warnings,
    };
  } finally {
    try {
      source.run("ROLLBACK");
    } catch {
      // transaction may not have started
    }
    source.close();
  }
}

export function applyImport(db: Database, dbPath: string, plan: ImportPlan): ImportReport {
  const safety = createBackup(db, dbPath, "pre-import");
  const report: ImportReport = {
    source: plan.source,
    safetyBackup: safety.path,
    sessions: { inserted: 0, skipped: 0 },
    prompts: { inserted: 0, skipped: 0 },
    observations: { inserted: 0, skipped: 0 },
    tasks: { inserted: 0, skipped: 0 },
    aliases: { inserted: 0, skipped: 0 },
    overrides: { inserted: 0, skipped: 0 },
    skippedRows: plan.skippedRows,
    warnings: [...plan.warnings],
  };

  db.run("PRAGMA busy_timeout = 10000");
  db.transaction(() => {
    for (const row of plan.sessions) {
      const result = db.run(
        `INSERT OR IGNORE INTO sessions
           (id, project, directory, title, files, started_at, ended_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.project,
          row.directory,
          row.title,
          row.files,
          row.started_at,
          row.ended_at,
        ],
      );
      if (result.changes > 0) report.sessions.inserted += 1;
      else report.sessions.skipped += 1;
    }

    for (const row of plan.sessionMerges) {
      db.run(
        `UPDATE sessions
         SET title = coalesce(title, ?),
             directory = coalesce(directory, ?),
             ended_at = coalesce(ended_at, ?)
         WHERE id = ?`,
        [row.title, row.directory, row.ended_at, row.id],
      );
      touchSessionFiles(db, row.id, safeArray(row.files));
      report.sessions.skipped += 1;
    }

    for (const row of plan.prompts) {
      const exists = db
        .query<{ id: number }, [string, number]>(
          "SELECT id FROM prompts WHERE session_id = ? AND created_at_epoch = ?",
        )
        .get(row.session_id, row.created_at_epoch);
      if (exists) {
        report.prompts.skipped += 1;
        continue;
      }
      db.run(
        `INSERT INTO prompts (session_id, project, body, created_at, created_at_epoch)
         VALUES (?, ?, ?, ?, ?)`,
        [row.session_id, row.project, row.body, row.created_at, row.created_at_epoch],
      );
      report.prompts.inserted += 1;
    }

    for (const row of plan.observations) {
      const hash = observationHash(row.project, row.title, row.body);
      const result = db.run(
        `INSERT OR IGNORE INTO observations
           (session_id, project, type, title, body, files, concepts, source, content_hash, created_at, created_at_epoch)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.session_id,
          row.project,
          row.type,
          row.title,
          row.body,
          row.files,
          row.concepts,
          row.source,
          hash,
          row.created_at,
          row.created_at_epoch,
        ],
      );
      if (result.changes > 0) report.observations.inserted += 1;
      else report.observations.skipped += 1;
    }

    for (const row of plan.tasks) {
      const exists = db
        .query<{ id: number }, [string, string, string]>(
          "SELECT id FROM tasks WHERE cwd = ? AND created_at = ? AND title = ?",
        )
        .get(row.cwd, row.created_at, row.title);
      if (exists) {
        report.tasks.skipped += 1;
        continue;
      }
      db.run(
        `INSERT INTO tasks
           (project, title, check_cmd, manual, status, cwd, created_at, checked_at, check_output, force_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.project,
          row.title,
          row.check_cmd,
          row.manual,
          row.status,
          row.cwd,
          row.created_at,
          row.checked_at,
          row.check_output,
          row.force_reason,
        ],
      );
      report.tasks.inserted += 1;
    }

    const liveAliases = new Map(
      db
        .query<{ alias: string; project: string }, []>("SELECT alias, project FROM project_aliases")
        .all()
        .map((alias) => [alias.alias, alias.project] as const),
    );
    for (const row of plan.aliases) {
      if (
        liveAliases.has(row.alias) ||
        createsAliasCycle(liveAliases, row.alias, row.project)
      ) {
        report.aliases.skipped += 1;
        if (!liveAliases.has(row.alias)) {
          report.warnings.push(`Alias ${row.alias} dilewati: akan membuat siklus project`);
        }
        continue;
      }
      const result = db.run(
        `INSERT OR IGNORE INTO project_aliases (alias, project, created_at)
         VALUES (?, ?, ?)`,
        [row.alias, row.project, row.created_at],
      );
      if (result.changes > 0) {
        liveAliases.set(row.alias, row.project);
        report.aliases.inserted += 1;
      } else {
        report.aliases.skipped += 1;
      }
    }

    for (const row of plan.overrides) {
      const result = db.run(
        `INSERT OR IGNORE INTO project_overrides (directory, project, updated_at)
         VALUES (?, ?, ?)`,
        [row.directory, row.project, row.updated_at],
      );
      if (result.changes > 0) report.overrides.inserted += 1;
      else report.overrides.skipped += 1;
    }

    migrateLegacyProjectsUnsafe(db);
  }).immediate();

  return report;
}
