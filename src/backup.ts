import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";

export type BackupKind = "manual" | "auto" | "pre-import";

export type BackupResult = {
  path: string;
  size: number;
};

export type BackupFile = {
  path: string;
  size: number;
  mtime: number;
  kind: BackupKind;
};

function stamp(): string {
  return new Date().toISOString().replace(/[-:.]/g, "");
}

function suffix(): string {
  return randomBytes(8).toString("hex");
}

function backupDirectory(dbPath: string, kind: BackupKind): string {
  const base = join(dirname(dbPath), "backups");
  const target = kind === "pre-import" ? join(base, "pre-import") : base;
  for (const directory of [base, target]) {
    if (existsSync(directory) && lstatSync(directory).isSymbolicLink()) {
      throw new Error(`Folder backup tidak boleh symlink: ${directory}`);
    }
  }
  return target;
}

function fileName(kind: BackupKind): string {
  const prefix = kind === "auto" ? "auto" : kind === "pre-import" ? "pre-import" : "memory";
  return `${prefix}-${stamp()}-${suffix()}.db`;
}

function checkIntegrity(path: string): void {
  const copy = new Database(path, { readonly: true });
  try {
    const row = copy
      .query<{ quick_check: string }, []>("PRAGMA quick_check")
      .get();
    if (row?.quick_check !== "ok") {
      throw new Error(`Backup gagal quick_check: ${row?.quick_check ?? "tidak diketahui"}`);
    }
  } finally {
    copy.close();
  }
}

export function createBackup(
  db: Database,
  dbPath: string,
  kind: BackupKind = "manual",
): BackupResult {
  if (dbPath === ":memory:" || dbPath.startsWith("file::memory:")) {
    throw new Error("Backup tidak didukung untuk database in-memory");
  }

  const directory = backupDirectory(dbPath, kind);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    chmodSync(directory, 0o700);
  }

  const finalPath = join(directory, fileName(kind));
  const partial = `${finalPath}.partial`;
  if (existsSync(finalPath) || existsSync(partial)) {
    throw new Error(`File backup sudah ada: ${finalPath}`);
  }

  try {
    db.run("VACUUM INTO ?", [partial]);
    chmodSync(partial, 0o600);
    checkIntegrity(partial);
    try {
      linkSync(partial, finalPath);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "EEXIST") throw error;
      const staging = `${finalPath}.${randomBytes(8).toString("hex")}.staging`;
      try {
        copyFileSync(partial, staging, constants.COPYFILE_EXCL);
        chmodSync(staging, 0o600);
        checkIntegrity(staging);
        linkSync(staging, finalPath);
      } finally {
        try {
          rmSync(staging, { force: true });
        } catch {
          // ignore staging cleanup failure
        }
      }
    }
    chmodSync(finalPath, 0o600);
    try {
      unlinkSync(partial);
    } catch {
      // the published file is already complete
    }
    return { path: finalPath, size: statSync(finalPath).size };
  } catch (error) {
    try {
      rmSync(partial, { force: true });
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

function kindOf(name: string): BackupKind | null {
  if (name.startsWith("auto-")) return "auto";
  if (name.startsWith("pre-import-")) return "pre-import";
  if (name.startsWith("memory-")) return "manual";
  return null;
}

export function listBackups(dbPath: string): BackupFile[] {
  const base = join(dirname(dbPath), "backups");
  for (const directory of [base, join(base, "pre-import")]) {
    if (existsSync(directory) && lstatSync(directory).isSymbolicLink()) {
      throw new Error(`Folder backup tidak boleh symlink: ${directory}`);
    }
  }
  const files: BackupFile[] = [];
  for (const [directory, prefix] of [
    [base, ""],
    [join(base, "pre-import"), "pre-import-"],
  ] as const) {
    if (!existsSync(directory)) continue;
    for (const name of readdirSync(directory)) {
      if (!name.endsWith(".db")) continue;
      const kind = kindOf(prefix ? `${prefix}${name.replace(/^pre-import-/, "")}` : name);
      if (!kind) continue;
      const path = join(directory, name);
      try {
        const stat = statSync(path);
        files.push({ path, size: stat.size, mtime: stat.mtimeMs, kind });
      } catch {
        // skip files that disappear during the scan
      }
    }
  }
  return files.sort((a, b) => b.mtime - a.mtime);
}

export function pruneBackups(
  dbPath: string,
  keep: number,
  includePreImport = false,
): string[] {
  if (!Number.isInteger(keep) || keep < 1) {
    throw new Error("--keep harus bilangan bulat minimal 1");
  }
  const base = join(dirname(dbPath), "backups");
  if (existsSync(base) && lstatSync(base).isSymbolicLink()) {
    throw new Error(`Folder backup tidak boleh symlink: ${base}`);
  }
  const groups = new Map<BackupKind, BackupFile[]>();
  for (const file of listBackups(dbPath)) {
    if (file.kind === "pre-import" && !includePreImport) continue;
    const group = groups.get(file.kind) ?? [];
    group.push(file);
    groups.set(file.kind, group);
  }
  const removed: string[] = [];
  for (const group of groups.values()) {
    for (const file of group.slice(keep)) {
      rmSync(file.path, { force: true });
      removed.push(file.path);
    }
  }
  return removed;
}
