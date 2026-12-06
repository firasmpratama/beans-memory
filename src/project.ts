import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { observationHash } from "./hash";

type LegacySession = {
  id: string;
  project: string;
  directory: string;
};

type ObservationRow = {
  id: number;
  title: string;
  body: string;
  content_hash: string;
};

function canonicalDirectory(directory: string): string {
  const resolved = resolve(directory);
  try {
    return realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

/**
 * Stable project key for one directory. The basename stays readable; the short
 * hash separates unrelated repositories that share a folder name.
 */
export function projectKey(directory: string): string {
  const path = canonicalDirectory(directory);
  const name = basename(path) || "root";
  const digest = createHash("sha256").update(path).digest("hex").slice(0, 8);
  return `${name}#${digest}`;
}

export function resolveProject(
  directory: string = process.cwd(),
  env: Record<string, string | undefined> = process.env,
): string {
  const override = env.MEMORY_PROJECT?.trim();
  return override || projectKey(directory);
}

export function resolveProjectForDirectory(
  db: Database,
  directory: string,
  explicit?: string,
  persist = true,
): string {
  const path = canonicalDirectory(directory);
  const override = explicit?.trim();
  if (override) {
    if (persist) setProjectOverride(db, path, override);
    return override;
  }
  try {
    const row = db
      .query<{ project: string }, [string]>(
        "SELECT project FROM project_overrides WHERE directory = ?",
      )
      .get(path);
    if (row) return row.project;
  } catch {
    // table may be absent in a read-only legacy database
  }
  return projectKey(path);
}

export function setProjectOverride(db: Database, directory: string, project: string): void {
  const path = canonicalDirectory(directory);
  const value = project.trim();
  if (!value) throw new Error("project override wajib diisi");
  db.run(
    `INSERT INTO project_overrides (directory, project, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(directory) DO UPDATE SET project = excluded.project, updated_at = excluded.updated_at`,
    [path, value, new Date().toISOString()],
  );
}

export function clearProjectOverride(db: Database, directory: string): boolean {
  const result = db.run("DELETE FROM project_overrides WHERE directory = ?", [
    canonicalDirectory(directory),
  ]);
  return result.changes > 0;
}

export type ProjectOverrideRow = {
  directory: string;
  project: string;
  updatedAt: string;
};

export function listProjectOverrides(db: Database): ProjectOverrideRow[] {
  return db
    .query<{ directory: string; project: string; updated_at: string }, []>(
      "SELECT directory, project, updated_at FROM project_overrides ORDER BY directory",
    )
    .all()
    .map((row) => ({ directory: row.directory, project: row.project, updatedAt: row.updated_at }));
}

export function resolveProjectAlias(db: Database, project: string): string {
  const seen = new Set<string>();
  let current = project;
  while (true) {
    if (seen.has(current)) throw new Error(`Siklus alias project: ${current}`);
    seen.add(current);
    const row = (() => {
      try {
        return db
          .query<{ project: string }, [string]>(
            "SELECT project FROM project_aliases WHERE alias = ?",
          )
          .get(current);
      } catch {
        return undefined;
      }
    })();
    if (!row) return current;
    current = row.project;
  }
}

export function projectKeys(db: Database, project: string): string[] {
  const canonical = resolveProjectAlias(db, project);
  const aliases = (() => {
    try {
      return db
        .query<{ alias: string; project: string }, []>(
          "SELECT alias, project FROM project_aliases ORDER BY alias",
        )
        .all();
    } catch {
      return [];
    }
  })()
    .filter((row) => {
      try {
        return resolveProjectAlias(db, row.alias) === canonical;
      } catch {
        return false;
      }
    })
    .map((row) => row.alias);
  return [canonical, ...aliases];
}

export type ProjectAliasRow = {
  alias: string;
  project: string;
  createdAt: string;
};

export function listProjectAliases(db: Database): ProjectAliasRow[] {
  return db
    .query<{ alias: string; project: string; created_at: string }, []>(
      "SELECT alias, project, created_at FROM project_aliases ORDER BY alias",
    )
    .all()
    .map((row) => ({ alias: row.alias, project: row.project, createdAt: row.created_at }));
}

export function linkProject(db: Database, alias: string, project: string): void {
  const cleanAlias = alias.trim();
  const cleanProject = project.trim();
  if (!cleanAlias || !cleanProject) throw new Error("alias dan project wajib diisi");
  const target = resolveProjectAlias(db, cleanProject);
  if (cleanAlias === target) throw new Error("siklus alias project");
  if (resolveProjectAlias(db, cleanAlias) === target) return;
  if (projectKeys(db, target).includes(cleanAlias)) {
    throw new Error("alias akan membuat siklus project");
  }
  db.run(
    `INSERT INTO project_aliases (alias, project, created_at)
     VALUES (?, ?, ?)
     ON CONFLICT(alias) DO UPDATE SET project = excluded.project, created_at = excluded.created_at`,
    [cleanAlias, target, new Date().toISOString()],
  );
}

export function unlinkProject(db: Database, alias: string): boolean {
  const result = db.run("DELETE FROM project_aliases WHERE alias = ?", [alias.trim()]);
  return result.changes > 0;
}

function moveObservation(db: Database, row: ObservationRow, project: string): boolean {
  const next = observationHash(project, row.title, row.body);
  if (next === row.content_hash) {
    db.run("UPDATE observations SET project = ? WHERE id = ?", [project, row.id]);
    return true;
  }

  const clash = db
    .query<{ id: number }, [string, number]>(
      "SELECT id FROM observations WHERE content_hash = ? AND id <> ?",
    )
    .get(next, row.id);
  if (clash) {
    // Keep the row under the old key instead of creating a second visible copy.
    return false;
  }

  db.run("UPDATE observations SET project = ?, content_hash = ? WHERE id = ?", [
    project,
    next,
    row.id,
  ]);
  return true;
}

function moveTasksForDirectory(db: Database, legacy: string, project: string): void {
  const rows = db
    .query<{ id: number; cwd: string }, [string]>(
      "SELECT id, cwd FROM tasks WHERE project = ?",
    )
    .all(legacy);
  for (const row of rows) {
    if (projectKey(row.cwd) === project) {
      db.run("UPDATE tasks SET project = ? WHERE id = ?", [project, row.id]);
    }
  }
}

function observationsForSession(
  db: Database,
  sessionID: string,
  project: string,
): ObservationRow[] {
  return db
    .query<ObservationRow, [string, string]>(
      `SELECT id, title, coalesce(body, '') AS body, content_hash
       FROM observations WHERE session_id = ? AND project = ?`,
    )
    .all(sessionID, project);
}

function orphanObservations(db: Database, project: string): ObservationRow[] {
  return db
    .query<ObservationRow, [string]>(
      `SELECT id, title, coalesce(body, '') AS body, content_hash
       FROM observations
       WHERE project = ? AND session_id IS NULL`,
    )
    .all(project);
}

/**
 * Move rows written under the old basename project key to the directory key.
 * Rows with a session follow that session's recorded directory. Unattached
 * rows move only when the legacy name belongs to exactly one directory.
 */
export function migrateLegacyProjectsUnsafe(db: Database): number {
  const sessions = db
    .query<LegacySession, []>("SELECT id, project, directory FROM sessions WHERE directory IS NOT NULL")
    .all();

  const groups = new Map<string, Set<string>>();
  for (const session of sessions) {
    if (session.project !== basename(resolve(session.directory))) continue;
    const directories = groups.get(session.project) ?? new Set<string>();
    directories.add(canonicalDirectory(session.directory));
    groups.set(session.project, directories);
  }

  let migrated = 0;
  for (const session of sessions) {
    const directory = resolve(session.directory);
    const key = projectKey(directory);
    if (session.project === key) continue;
    if (session.project !== basename(directory)) continue;

    for (const row of observationsForSession(db, session.id, session.project)) {
      moveObservation(db, row, key);
    }
    db.run("UPDATE prompts SET project = ? WHERE session_id = ? AND project = ?", [
      key,
      session.id,
      session.project,
    ]);
    db.run("UPDATE sessions SET project = ? WHERE id = ?", [key, session.id]);
    migrated += 1;
  }

  for (const [project, directories] of groups) {
    if (directories.size !== 1) continue;
    const directory = directories.values().next().value;
    if (!directory) continue;
    const key = projectKey(directory);
    if (project === key) continue;
    for (const row of orphanObservations(db, project)) {
      moveObservation(db, row, key);
    }
    moveTasksForDirectory(db, project, key);
  }

  return migrated;
}

export function migrateLegacyProjects(db: Database): number {
  let migrated = 0;
  db.transaction(() => {
    migrated = migrateLegacyProjectsUnsafe(db);
  })();
  return migrated;
}

/**
 * Move rows written before the directory key existed when the current folder is
 * the only known owner of that legacy name. Callers run this for the folder the
 * user actually opened; an explicit MEMORY_PROJECT override skips it.
 */
export function claimLegacyOrphans(db: Database, directory: string): number {
  const path = canonicalDirectory(directory);
  const key = projectKey(path);
  const legacy = basename(path);
  if (key === legacy) return 0;

  const occupied = db
    .query<{ project: string }, [string, string]>(
      `SELECT project FROM observations WHERE project = ?
       UNION ALL
       SELECT project FROM prompts WHERE project = ?
       LIMIT 1`,
    )
    .get(key, key);
  if (occupied) return 0;

  const sessions = db
    .query<{ directory: string }, []>(
      "SELECT DISTINCT directory FROM sessions WHERE directory IS NOT NULL",
    )
    .all();
  for (const session of sessions) {
    const sessionPath = canonicalDirectory(session.directory);
    if (basename(sessionPath) !== legacy) continue;
    if (sessionPath !== path) return 0;
  }

  let moved = 0;
  db.transaction(() => {
    const rows = db
      .query<ObservationRow, [string]>(
        `SELECT id, title, coalesce(body, '') AS body, content_hash
         FROM observations WHERE project = ?`,
      )
      .all(legacy);
    for (const row of rows) {
      if (moveObservation(db, row, key)) moved += 1;
    }
    db.run("UPDATE prompts SET project = ? WHERE project = ?", [key, legacy]);
    db.run("UPDATE sessions SET project = ? WHERE project = ?", [key, legacy]);
    moveTasksForDirectory(db, legacy, key);
  })();

  return moved;
}
