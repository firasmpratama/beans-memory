import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directory = mkdtempSync(join(tmpdir(), "beans-memory-cli-"));
const db = join(directory, "memory.db");
const cli = join(import.meta.dir, "..", "src", "cli.ts");

function run(args: string[], database = db): { code: number; out: string; err: string } {
  const result = Bun.spawnSync({
    cmd: [process.execPath, cli, ...args],
    env: { ...process.env, MEMORY_DB: database, MEMORY_PROJECT: "demo" },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode ?? -1,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
  };
}

afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe("cli", () => {
  test("note, search, get, and stats", () => {
    const note = run([
      "note",
      "--title",
      "CLI smoke",
      "--body",
      "catatan dari cli",
      "--type",
      "decision",
      "--files",
      "src/a.ts,src/b.ts",
    ]);
    expect(note.code).toBe(0);
    expect(note.out).toContain("tersimpan");

    const search = run(["search", "catatan", "--limit", "5"]);
    expect(search.code).toBe(0);
    expect(search.out).toContain("CLI smoke");

    const get = run(["get", "1"]);
    expect(get.code).toBe(0);
    expect(get.out).toContain("catatan dari cli");
    expect(get.out).toContain("src/a.ts");

    const stats = run(["stats"]);
    expect(stats.code).toBe(0);
    expect(stats.out).toContain("1 catatan");
  });

  test("deduplicates identical notes", () => {
    run(["note", "--title", "Sama", "--body", "isi"]);
    const second = run(["note", "--title", "Sama", "--body", "isi"]);
    expect(second.code).toBe(0);
    expect(second.out).toContain("identik");
  });

  test("json output is machine readable", () => {
    const result = run(["stats", "--json"]);
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out);
    expect(parsed.observations).toBeGreaterThanOrEqual(2);
  });

  test("bounds zero, negative, fractional, and very large result limits", () => {
    for (const title of ["Boundary marker one", "Boundary marker two", "Boundary marker three"]) {
      const saved = run(["note", "--title", title, "--body", "boundsentinel"]);
      expect(saved.code).toBe(0);
    }

    const zero = run(["search", "boundsentinel", "--limit", "0", "--json"]);
    const negative = run(["search", "boundsentinel", "--limit=-5", "--json"]);
    const fractional = run(["search", "boundsentinel", "--limit", "2.9", "--json"]);
    const huge = run(["search", "boundsentinel", "--limit", "999999999", "--json"]);

    expect(JSON.parse(zero.out)).toHaveLength(1);
    expect(JSON.parse(negative.out)).toHaveLength(1);
    expect(JSON.parse(fractional.out)).toHaveLength(2);
    expect(JSON.parse(huge.out)).toHaveLength(3);
  });

  test("doctor does not write to the database", () => {
    run(["note", "--title", "Doctor marker", "--body", "x"]);
    const before = statSync(db).mtimeMs;
    const result = run(["doctor"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("Schema:");
    expect(statSync(db).mtimeMs).toBe(before);
  });

  test("doctor tolerates a legacy database without prompts, sessions, or tasks", () => {
    const legacyPath = join(directory, "legacy-doctor.db");
    const legacy = new Database(legacyPath, { create: true });
    legacy.run(
      `CREATE TABLE observations (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         project TEXT NOT NULL,
         type TEXT NOT NULL,
         title TEXT NOT NULL,
         body TEXT,
         files TEXT,
         concepts TEXT,
         source TEXT,
         content_hash TEXT,
         created_at TEXT NOT NULL,
         created_at_epoch INTEGER NOT NULL
       )`,
    );
    legacy.run(
      `INSERT INTO observations (project, type, title, body, created_at, created_at_epoch)
       VALUES ('demo', 'note', 'legacy note', 'old body', '2026-01-01T00:00:00.000Z', 1)`,
    );
    legacy.close();

    const result = run(["doctor", "--json"], legacyPath);

    expect(result.code).toBe(0);
    expect(JSON.parse(result.out)).toMatchObject({
      observations: 1,
      prompts: 0,
      sessions: 0,
      projects: 1,
    });
  });

  test("links and unlinks a project alias", () => {
    run(["note", "--title", "Alias note", "--body", "aliasbody"]);
    expect(run(["project", "link", "demo-old", "demo"]).code).toBe(0);
    expect(run(["project", "list"]).out).toContain("demo-old -> demo");
    expect(run(["--project", "demo-old", "search", "aliasbody"]).out).toContain("Alias note");
    expect(run(["project", "unlink", "demo-old"]).code).toBe(0);
  });

  test("unknown command exits non-zero", () => {
    const result = run(["--tidak-ada"]);
    expect(result.code).not.toBe(0);
  });

  test("task ledger add, check, and report", () => {
    const added = run([
      "task",
      "add",
      "CLI check passes",
      "--check",
      'bun -e "process.exit(0)"',
    ]);
    expect(added.code).toBe(0);
    expect(added.out).toMatch(/#\d+/);

    const checked = run(["task", "check"]);
    expect(checked.code).toBe(0);
    expect(checked.out).toContain("passed");

    const report = run(["task", "report"]);
    expect(report.code).toBe(0);
    expect(report.out).toContain("selesai");
  });

  test("manual task blocks report until done", () => {
    const added = run(["task", "add", "CLI manual task", "--manual"]);
    expect(added.code).toBe(0);
    const id = added.out.match(/#(\d+)/)?.[1];
    expect(id).toBeDefined();

    const blocked = run(["task", "report"]);
    expect(blocked.code).toBe(1);
    expect(blocked.out).toContain("terbuka");

    const done = run(["task", "done", String(id)]);
    expect(done.code).toBe(0);
    expect(run(["task", "report"]).code).toBe(0);

    const list = run(["task", "list", "--json"]);
    expect(list.code).toBe(0);
    const parsed = JSON.parse(list.out) as Array<{ id: number; status: string }>;
    expect(parsed.find((task) => task.id === Number(id))?.status).toBe("passed");
  });

  test("task force requires a reason", () => {
    const added = run(["task", "add", "CLI flaky task", "--check", 'bun -e "process.exit(9)"']);
    const id = added.out.match(/#(\d+)/)?.[1];
    expect(id).toBeDefined();

    const withoutReason = run(["task", "force", String(id)]);
    expect(withoutReason.code).not.toBe(0);

    const forced = run(["task", "force", String(id), "--reason", "manual verification"]);
    expect(forced.code).toBe(0);
    expect(forced.out).toContain("forced");
  });

  test("task JSON check and report preserve failed versus forced states", () => {
    const runForProject = (args: string[]) => run(["--project", "task-json-report", ...args]);
    const added = runForProject([
      "task",
      "add",
      "CLI JSON failure",
      "--check",
      `bun -e "console.log('json-check-output'); process.exit(7)"`,
      "--json",
    ]);
    expect(added.code).toBe(0);
    const id = (JSON.parse(added.out) as { id: number }).id;

    const checked = runForProject(["task", "check", String(id), "--json"]);
    expect(checked.code).toBe(1);
    const checkedTasks = JSON.parse(checked.out) as Array<{
      id: number;
      status: string;
      output: string | null;
    }>;
    expect(checkedTasks).toHaveLength(1);
    expect(checkedTasks[0]).toMatchObject({
      id,
      status: "failed",
    });
    expect(checkedTasks[0]?.output).toContain("json-check-output");

    const failedReport = runForProject(["task", "report", "--json"]);
    expect(failedReport.code).toBe(1);
    expect(JSON.parse(failedReport.out)).toMatchObject({ total: 1, done: 0, open: 1 });

    const forced = runForProject([
      "task",
      "force",
      String(id),
      "--reason",
      "verified outside this run",
      "--json",
    ]);
    expect(forced.code).toBe(0);
    expect(JSON.parse(forced.out)).toMatchObject({
      id,
      status: "forced",
      forceReason: "verified outside this run",
    });

    const finalReport = runForProject(["task", "report", "--json"]);
    expect(finalReport.code).toBe(0);
    expect(JSON.parse(finalReport.out)).toMatchObject({ total: 1, done: 1, open: 0 });
    expect(JSON.parse(finalReport.out).tasks[0]).toMatchObject({
      id,
      status: "forced",
      forceReason: "verified outside this run",
    });
  });

  test("task check rejects a missing id", () => {
    const result = run(["task", "check", "99999"]);
    expect(result.code).not.toBe(0);
    expect(result.err).toContain("tidak ditemukan");
  });

  if (process.platform !== "win32") {
    test("task check exits without waiting for a background child", () => {
      const added = run(["task", "add", "CLI background child", "--check", "sleep 2 &"]);
      const id = added.out.match(/#(\d+)/)?.[1];
      expect(id).toBeDefined();

      const started = Date.now();
      const checked = run(["task", "check", String(id)]);
      expect(checked.code).toBe(0);
      expect(checked.out).toContain("passed");
      expect(Date.now() - started).toBeLessThan(1500);
    });
  }
});
