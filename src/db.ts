import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { migrateLegacyProjectsUnsafe } from "./project";

export const SCHEMA_VERSION = 1;

export function resolveDbPath(
  _directory: string = process.cwd(),
  home: string = homedir(),
  copyLegacy = true,
  ensure = true,
): string {
  const override = process.env.MEMORY_DB;
  if (override) {
    if (ensure) mkdirSync(dirname(override), { recursive: true, mode: 0o700 });
    return resolve(override);
  }
  const folder = join(home, ".local", "share", "beans-memory");
  if (ensure) mkdirSync(folder, { recursive: true, mode: 0o700 });
  const current = join(folder, "memory.db");
  const legacy = join(home, ".local", "share", "agent-memory", "memory.db");
  if (copyLegacy && ensure && !existsSync(current) && existsSync(legacy)) {
    let old: Database | undefined;
    try {
      old = new Database(legacy, { readonly: true });
      old.run("VACUUM INTO ?", [current]);
    } catch {
      // leave the legacy database untouched if the copy fails
    } finally {
      try {
        old?.close();
      } catch {
        // ignore a close failure on an unreadable database
      }
    }
  }
  return current;
}

function secure(path: string): void {
  if (path === ":memory:" || path.startsWith("file::memory:")) return;
  // POSIX mode bits do not apply on Windows; ACLs are inherited from the user profile.
  if (process.platform === "win32") return;
  try {
    chmodSync(path, 0o600);
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error));
  }
  for (const file of [`${path}-wal`, `${path}-shm`]) {
    try {
      chmodSync(file, 0o600);
    } catch {
      // sidecar may not exist yet
    }
  }
}

function isBusy(error: unknown): boolean {
  const record = error as { code?: string; message?: string };
  return (
    record?.code === "SQLITE_BUSY" ||
    record?.code === "SQLITE_LOCKED" ||
    /locked|busy/i.test(String(record?.message ?? ""))
  );
}

export function openDb(path: string = resolveDbPath()): Database {
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    let db: Database | undefined;
    try {
      db = new Database(path, { create: true });
      db.run("PRAGMA busy_timeout = 5000");
      secure(path);
      db.run("PRAGMA journal_mode = WAL");
      db.run("PRAGMA foreign_keys = ON");
      migrate(db);
      secure(path);
      return db;
    } catch (error) {
      try {
        db?.close();
      } catch {
        // ignore close failure
      }
      if (!isBusy(error)) throw error;
      lastError = error;
      Bun.sleepSync(50 * (attempt + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function migrate(db: Database): void {
  const version =
    db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
  if (version > SCHEMA_VERSION) {
    throw new Error(
      `Database memakai schema v${version}, lebih baru dari v${SCHEMA_VERSION}. Perbarui beans-memory.`,
    );
  }

  db.transaction(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      directory TEXT,
      title TEXT,
      files TEXT NOT NULL DEFAULT '[]',
      started_at TEXT NOT NULL,
      ended_at TEXT
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS prompts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      project TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS observations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT,
      project TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'note',
      title TEXT NOT NULL,
      body TEXT,
      files TEXT NOT NULL DEFAULT '[]',
      concepts TEXT NOT NULL DEFAULT '[]',
      source TEXT NOT NULL DEFAULT 'agent',
      content_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL
    )
  `);

  db.run(`
    CREATE VIRTUAL TABLE IF NOT EXISTS observations_fts USING fts5(
      title,
      body,
      files,
      content='observations',
      content_rowid='id',
      tokenize='unicode61'
    )
  `);

  db.run(`
    CREATE TRIGGER IF NOT EXISTS observations_ai AFTER INSERT ON observations BEGIN
      INSERT INTO observations_fts(rowid, title, body, files)
      VALUES (new.id, new.title, coalesce(new.body, ''), new.files);
    END
  `);

  db.run(`
    CREATE TRIGGER IF NOT EXISTS observations_ad AFTER DELETE ON observations BEGIN
      INSERT INTO observations_fts(observations_fts, rowid, title, body, files)
      VALUES ('delete', old.id, old.title, coalesce(old.body, ''), old.files);
    END
  `);

  db.run(`
    CREATE TRIGGER IF NOT EXISTS observations_au AFTER UPDATE ON observations BEGIN
      INSERT INTO observations_fts(observations_fts, rowid, title, body, files)
      VALUES ('delete', old.id, old.title, coalesce(old.body, ''), old.files);
      INSERT INTO observations_fts(rowid, title, body, files)
      VALUES (new.id, new.title, coalesce(new.body, ''), new.files);
    END
  `);

  db.run(
    "CREATE INDEX IF NOT EXISTS idx_observations_project_date ON observations(project, created_at_epoch DESC)",
  );
  db.run(
    "CREATE INDEX IF NOT EXISTS idx_prompts_project_date ON prompts(project, created_at_epoch DESC)",
  );
  db.run(
    "CREATE INDEX IF NOT EXISTS idx_prompts_session_epoch ON prompts(session_id, created_at_epoch)",
  );

  db.run(`
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project TEXT NOT NULL,
      title TEXT NOT NULL,
      check_cmd TEXT,
      manual INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      cwd TEXT NOT NULL,
      created_at TEXT NOT NULL,
      checked_at TEXT,
      check_output TEXT,
      force_reason TEXT
    )
  `);
  db.run(
    "CREATE INDEX IF NOT EXISTS idx_tasks_project_status ON tasks(project, status, id)",
  );
  db.run(
    "CREATE INDEX IF NOT EXISTS idx_tasks_identity ON tasks(cwd, created_at, title)",
  );
  db.run(`
    CREATE TABLE IF NOT EXISTS project_aliases (
      alias TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `);
  db.run(
    "CREATE INDEX IF NOT EXISTS idx_project_aliases_project ON project_aliases(project)",
  );
  db.run(`
    CREATE TABLE IF NOT EXISTS project_overrides (
      directory TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);

  if (version < SCHEMA_VERSION) {
    db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }

  if (version === 0) {
    db.run("INSERT INTO observations_fts(observations_fts) VALUES('rebuild')");
  }

  migrateLegacyProjectsUnsafe(db);
  })();
}
