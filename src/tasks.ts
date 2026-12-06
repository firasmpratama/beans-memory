import type { Database } from "bun:sqlite";
import { closeSync, mkdtempSync, openSync, readSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { projectKeys, resolveProjectAlias } from "./project";

export type TaskStatus = "pending" | "passed" | "failed" | "forced";

export type Task = {
  id: number;
  project: string;
  title: string;
  checkCmd: string | null;
  manual: boolean;
  status: TaskStatus;
  cwd: string;
  createdAt: string;
  checkedAt: string | null;
  output: string | null;
  forceReason: string | null;
};

type TaskRow = {
  id: number;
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

export type TaskReport = {
  total: number;
  done: number;
  open: number;
  tasks: Task[];
};

const CHECK_TIMEOUT_MS = 120_000;
const OUTPUT_LIMIT = 4000;
const READER_GRACE_MS = 500;

type ActiveCheck = {
  pid: number;
  kill: (signal?: number | NodeJS.Signals) => void;
  unref: () => void;
};

const activeChecks = new Set<ActiveCheck>();

function mapRow(row: TaskRow): Task {
  return {
    id: row.id,
    project: row.project,
    title: row.title,
    checkCmd: row.check_cmd,
    manual: row.manual === 1,
    status: row.status as TaskStatus,
    cwd: row.cwd,
    createdAt: row.created_at,
    checkedAt: row.checked_at,
    output: row.check_output,
    forceReason: row.force_reason,
  };
}

function getTask(db: Database, id: number, project: string): Task | null {
  const keys = projectKeys(db, project);
  const placeholders = keys.map(() => "?").join(",");
  const row = db
    .query<TaskRow, (number | string)[]>(
      `SELECT id, project, title, check_cmd, manual, status, cwd, created_at, checked_at,
              check_output, force_reason
       FROM tasks WHERE id = ? AND project IN (${placeholders})`,
    )
    .get(id, ...keys);
  return row ? mapRow(row) : null;
}

export function addTask(
  db: Database,
  input: { project: string; title: string; check?: string; manual?: boolean; cwd?: string },
): number {
  const title = input.title.trim().slice(0, 300);
  const check = input.check?.trim() ?? "";
  if (!title) throw new Error("judul task wajib diisi");
  if (input.manual && check) throw new Error("pilih --check atau --manual, bukan keduanya");
  if (!input.manual && !check) throw new Error("task butuh --check atau --manual");

  const now = new Date().toISOString();
  const canonical = resolveProjectAlias(db, input.project);
  const result = db.run(
    `INSERT INTO tasks (project, title, check_cmd, manual, status, cwd, created_at)
     VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
    [canonical, title, check || null, input.manual ? 1 : 0, resolve(input.cwd ?? process.cwd()), now],
  );
  return Number(result.lastInsertRowid);
}

export function listTasks(db: Database, project: string): Task[] {
  const keys = projectKeys(db, project);
  const placeholders = keys.map(() => "?").join(",");
  return db
    .query<TaskRow, string[]>(
      `SELECT id, project, title, check_cmd, manual, status, cwd, created_at, checked_at,
              check_output, force_reason
       FROM tasks WHERE project IN (${placeholders})
       ORDER BY CASE status
         WHEN 'pending' THEN 0
         WHEN 'failed' THEN 1
         WHEN 'forced' THEN 2
         ELSE 3
       END, id`,
    )
    .all(...keys)
    .map(mapRow);
}

function killTree(proc: { pid: number; kill: (signal?: number | NodeJS.Signals) => void }): void {
  if (process.platform === "win32") {
    try {
      const result = Bun.spawnSync({
        cmd: ["taskkill", "/pid", String(proc.pid), "/t", "/f"],
        stdout: "ignore",
        stderr: "ignore",
      });
      if (result.exitCode === 0) return;
    } catch {
      // fall through to the direct kill
    }
  } else {
    try {
      process.kill(-proc.pid, "SIGKILL");
      return;
    } catch {
      // fall through to the direct kill
    }
  }
  try {
    proc.kill("SIGKILL");
  } catch {
    // already gone
  }
}

export function killActiveChecks(): void {
  for (const proc of activeChecks) {
    killTree(proc);
    try {
      proc.unref();
    } catch {
      // already gone
    }
  }
  activeChecks.clear();
}

process.once("exit", killActiveChecks);

function runCheck(task: Task, timeoutMs: number): Promise<{ status: TaskStatus; output: string }> {
  const cmd =
    process.platform === "win32"
      ? ["cmd.exe", "/d", "/s", "/c", task.checkCmd ?? ""]
      : ["/bin/sh", "-c", task.checkCmd ?? ""];
  const useFiles = process.platform === "win32";
  const tempDir = useFiles ? mkdtempSync(join(tmpdir(), "beans-check-")) : null;
  const stdoutPath = tempDir ? join(tempDir, "stdout.log") : "";
  const stderrPath = tempDir ? join(tempDir, "stderr.log") : "";
  let stdoutFd: number | undefined;
  let stderrFd: number | undefined;

  const closeFiles = () => {
    if (stdoutFd !== undefined) {
      try {
        closeSync(stdoutFd);
      } catch {
        // already closed
      }
      stdoutFd = undefined;
    }
    if (stderrFd !== undefined) {
      try {
        closeSync(stderrFd);
      } catch {
        // already closed
      }
      stderrFd = undefined;
    }
  };

  const result = (
    code: number | null,
    stdout: string,
    stderr: string,
    signal: string | null | undefined,
  ): { status: TaskStatus; output: string } => {
    let output = [stdout, stderr].filter((part) => part.trim()).join("\n").trim();
    if (signal) output += `\n[terminated by signal ${signal}]`;
    return {
      status: code === 0 ? "passed" : "failed",
      output: output.slice(-OUTPUT_LIMIT),
    };
  };

  return (async () => {
    let active: ActiveCheck | undefined;
    try {
      if (tempDir) {
        stdoutFd = openSync(stdoutPath, "w");
        stderrFd = openSync(stderrPath, "w");
      }
      const proc = Bun.spawn({
        cmd,
        cwd: task.cwd,
        stdout: stdoutFd ?? "pipe",
        stderr: stderrFd ?? "pipe",
        env: process.env,
        timeout: timeoutMs,
        detached: process.platform !== "win32",
      });
      active = proc;
      activeChecks.add(active);
      const signal = proc.signalCode ? String(proc.signalCode) : undefined;
      if (tempDir) {
        const code = await proc.exited;
        closeFiles();
        return result(code, readFileTail(stdoutPath), readFileTail(stderrPath), signal);
      }
      const stdoutStream = typeof proc.stdout === "object" ? proc.stdout : undefined;
      const stderrStream = typeof proc.stderr === "object" ? proc.stderr : undefined;
      const readers = Promise.all([
        readTail(stdoutStream).catch(() => ""),
        readTail(stderrStream).catch(() => ""),
      ]);
      const code = await proc.exited;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const grace = new Promise<[string, string]>((resolve) => {
        timer = setTimeout(() => {
          killTree(proc);
          void stdoutStream?.cancel().catch(() => {});
          void stderrStream?.cancel().catch(() => {});
          proc.unref();
          resolve(["", ""]);
        }, READER_GRACE_MS);
      });
      const [stdout, stderr] = await Promise.race([readers, grace]);
      if (timer) clearTimeout(timer);
      return result(code, stdout, stderr, signal);
    } catch (error) {
      return {
        status: "failed",
        output: (error instanceof Error ? error.message : String(error)).slice(-OUTPUT_LIMIT),
      };
    } finally {
      closeFiles();
      if (tempDir) rmSync(tempDir, { recursive: true, force: true });
      if (active) activeChecks.delete(active);
    }
  })();
}

async function readTail(stream: ReadableStream<Uint8Array> | undefined): Promise<string> {
  if (!stream) return "";
  const decoder = new TextDecoder();
  let tail = "";
  for await (const chunk of stream) {
    tail += decoder.decode(chunk, { stream: true });
    if (tail.length > OUTPUT_LIMIT) tail = tail.slice(-OUTPUT_LIMIT);
  }
  tail += decoder.decode();
  return tail.slice(-OUTPUT_LIMIT);
}

function readFileTail(path: string): string {
  try {
    const size = statSync(path).size;
    if (size === 0) return "";
    const length = Math.min(size, OUTPUT_LIMIT * 4);
    const fd = openSync(path, "r");
    try {
      const buffer = Buffer.alloc(length);
      const read = readSync(fd, buffer, 0, length, size - length);
      return buffer.subarray(0, read).toString("utf8").slice(-OUTPUT_LIMIT);
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
}

export async function checkTask(
  db: Database,
  task: Task,
  timeoutMs = CHECK_TIMEOUT_MS,
): Promise<Task> {
  if (!task.checkCmd) throw new Error("task manual tidak punya check");
  const result = await runCheck(task, timeoutMs);
  db.run(
    `UPDATE tasks SET status = ?, checked_at = ?, check_output = ?, force_reason = NULL
     WHERE id = ? AND project = ?`,
    [result.status, new Date().toISOString(), result.output || null, task.id, task.project],
  );
  return getTask(db, task.id, task.project) ?? task;
}

export async function checkTasks(
  db: Database,
  project: string,
  ids?: number[],
): Promise<Task[]> {
  const selected = new Set(ids);
  const all = listTasks(db, project);
  if (selected.size > 0) {
    const byId = new Map(all.map((task) => [task.id, task]));
    for (const id of selected) {
      const task = byId.get(id);
      if (!task) throw new Error(`task #${id} tidak ditemukan`);
      if (!task.checkCmd) throw new Error(`task #${id} tidak punya check; gunakan task done`);
    }
  }

  const tasks = all.filter((task) => {
    if (!task.checkCmd) return false;
    if (selected.size > 0) return selected.has(task.id);
    return task.status === "pending" || task.status === "failed";
  });

  const checked: Task[] = [];
  for (const task of tasks) checked.push(await checkTask(db, task));
  return checked;
}

export function doneTask(db: Database, id: number, project: string): Task | null {
  const task = getTask(db, id, project);
  if (!task) throw new Error("task tidak ditemukan");
  if (!task.manual) throw new Error("task ini punya check; jalankan task check atau task force");

  db.run(
    `UPDATE tasks SET status = 'passed', checked_at = ?, check_output = 'manual', force_reason = NULL
     WHERE id = ? AND project = ?`,
    [new Date().toISOString(), id, task.project],
  );
  return getTask(db, id, task.project);
}

export function forceTask(
  db: Database,
  id: number,
  project: string,
  reason: string,
): Task | null {
  const clean = reason.trim();
  if (!clean) throw new Error("alasan force wajib diisi");
  const task = getTask(db, id, project);
  if (!task) throw new Error("task tidak ditemukan");

  db.run(
    `UPDATE tasks SET status = 'forced', checked_at = ?, force_reason = ?
     WHERE id = ? AND project = ?`,
    [new Date().toISOString(), clean.slice(0, 500), id, task.project],
  );
  return getTask(db, id, task.project);
}

export function removeTask(db: Database, id: number, project: string): boolean {
  const keys = projectKeys(db, project);
  const placeholders = keys.map(() => "?").join(",");
  const result = db.run(
    `DELETE FROM tasks WHERE id = ? AND project IN (${placeholders})`,
    [id, ...keys],
  );
  return result.changes > 0;
}

export function reportTasks(db: Database, project: string): TaskReport {
  const tasks = listTasks(db, project);
  const done = tasks.filter((task) => task.status === "passed" || task.status === "forced").length;
  return { total: tasks.length, done, open: tasks.length - done, tasks };
}
