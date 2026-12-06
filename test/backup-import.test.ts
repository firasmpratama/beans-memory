import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBackup, listBackups, pruneBackups } from "../src/backup";
import { openDb } from "../src/db";
import { applyImport, scanBackup } from "../src/import-backup";
import {
  linkProject,
  listProjectAliases,
  listProjectOverrides,
  setProjectOverride,
} from "../src/project";
import { listProjects } from "../src/projects";
import { addObservation, addPrompt, ensureSession } from "../src/repo";
import { addTask } from "../src/tasks";

let directory: string;
let targetPath: string;
let db: ReturnType<typeof openDb>;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "beans-memory-backup-"));
  targetPath = join(directory, "memory.db");
  db = openDb(targetPath);
});

afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

function makeSource(): string {
  const sourcePath = join(directory, "source.db");
  const source = openDb(sourcePath);
  ensureSession(source, { id: "source-session", project: "source", directory });
  addPrompt(source, {
    sessionID: "source-session",
    project: "source",
    body: "password=source-secret",
  });
  addObservation(source, { project: "source", title: "from backup", body: "imported body" });
  addTask(source, {
    project: "source",
    title: "imported task",
    manual: true,
    cwd: directory,
  });
  source.close();
  return sourcePath;
}

describe("backup", () => {
  test("creates a consistent private SQLite snapshot", () => {
    addObservation(db, { project: "alpha", title: "backup note", body: "keep me" });

    const result = createBackup(db, targetPath, "manual");
    expect(existsSync(result.path)).toBe(true);
    expect(result.path).toStartWith(join(directory, "backups"));
    expect(result.size).toBeGreaterThan(0);

    const copy = new Database(result.path, { readonly: true });
    expect(
      copy.query<{ quick_check: string }, []>("PRAGMA quick_check").get()?.quick_check,
    ).toBe("ok");
    expect(copy.query<{ title: string }, []>("SELECT title FROM observations").get()?.title).toBe(
      "backup note",
    );
    copy.close();

    if (process.platform !== "win32") {
      expect(statSync(result.path).mode & 0o777).toBe(0o600);
    }
  });

  test("never overwrites an existing backup", () => {
    addObservation(db, { project: "alpha", title: "a", body: "b" });
    const first = createBackup(db, targetPath, "manual");
    const second = createBackup(db, targetPath, "manual");
    expect(second.path).not.toBe(first.path);

    const autoFirst = createBackup(db, targetPath, "auto");
    const autoSecond = createBackup(db, targetPath, "auto");
    expect(autoSecond.path).not.toBe(autoFirst.path);
  });

  test("lists and prunes only manual/auto backups", () => {
    addObservation(db, { project: "alpha", title: "a", body: "b" });
    createBackup(db, targetPath, "manual");
    createBackup(db, targetPath, "manual");
    createBackup(db, targetPath, "auto");
    createBackup(db, targetPath, "auto");
    createBackup(db, targetPath, "pre-import");
    createBackup(db, targetPath, "pre-import");

    expect(listBackups(targetPath).filter((file) => file.kind === "manual")).toHaveLength(2);
    const removed = pruneBackups(targetPath, 1);
    expect(removed).toHaveLength(2);
    expect(listBackups(targetPath).filter((file) => file.kind === "manual")).toHaveLength(1);
    expect(listBackups(targetPath).filter((file) => file.kind === "auto")).toHaveLength(1);
    expect(listBackups(targetPath).filter((file) => file.kind === "pre-import")).toHaveLength(2);
    pruneBackups(targetPath, 1, true);
    expect(listBackups(targetPath).filter((file) => file.kind === "pre-import")).toHaveLength(1);
  });

  if (process.platform !== "win32") {
    test("refuses to prune through a symlinked backup directory", () => {
      const target = join(directory, "backup-target");
      mkdirSync(target);
      writeFileSync(join(target, "memory-old.db"), "x");
      symlinkSync(target, join(directory, "backups"), "dir");

      expect(() => pruneBackups(targetPath, 1)).toThrow("symlink");
      expect(existsSync(join(target, "memory-old.db"))).toBe(true);
    });

    test("refuses a symlinked pre-import directory", () => {
      const target = join(directory, "pre-target");
      mkdirSync(target);
      mkdirSync(join(directory, "backups"));
      symlinkSync(target, join(directory, "backups", "pre-import"), "dir");

      expect(() => listBackups(targetPath)).toThrow("symlink");
    });
  }
});

describe("projects", () => {
  test("aggregates counts across tables", () => {
    addObservation(db, { project: "alpha", title: "A", body: "a" });
    ensureSession(db, { id: "s1", project: "alpha", directory });
    addPrompt(db, { sessionID: "s1", project: "alpha", body: "hello" });
    addTask(db, { project: "alpha", title: "task", manual: true, cwd: directory });

    expect(listProjects(db)[0]).toMatchObject({
      project: "alpha",
      observations: 1,
      prompts: 1,
      sessions: 1,
      tasks: 1,
    });
  });
});

describe("import backup", () => {
  test("dry-run reports changes without writing", () => {
    const source = makeSource();
    const plan = scanBackup(db, targetPath, source, { withPrompts: true, withTasks: true });

    expect(plan.counts.observations.inserted).toBe(1);
    expect(plan.counts.sessions.inserted).toBe(1);
    expect(plan.counts.prompts.inserted).toBe(1);
    expect(plan.counts.tasks.inserted).toBe(1);
    expect(db.query<{ n: number }, []>("SELECT count(*) AS n FROM observations").get()?.n).toBe(0);
  });

  test("merges a backup, redacts prompts, and is idempotent", () => {
    const source = makeSource();
    addObservation(db, { project: "alpha", title: "current", body: "keep" });

    const plan = scanBackup(db, targetPath, source, { withPrompts: true, withTasks: true });
    const report = applyImport(db, targetPath, plan);

    expect(report.observations.inserted).toBe(1);
    expect(report.sessions.inserted).toBe(1);
    expect(report.prompts.inserted).toBe(1);
    expect(report.tasks.inserted).toBe(1);
    expect(report.safetyBackup && existsSync(report.safetyBackup)).toBe(true);
    expect(
      db.query<{ body: string }, []>("SELECT body FROM prompts WHERE project = 'source'").get()
        ?.body,
    ).toBe("password=***");
    expect(
      db.query<{ title: string }, []>("SELECT title FROM observations WHERE project = 'alpha'").get()
        ?.title,
    ).toBe("current");

    const again = scanBackup(db, targetPath, source, { withPrompts: true, withTasks: true });
    const second = applyImport(db, targetPath, again);
    expect(second.observations.inserted).toBe(0);
    expect(second.sessions.inserted).toBe(0);
    expect(second.prompts.inserted).toBe(0);
    expect(second.tasks.inserted).toBe(0);
  });

  test("does not import prompts or tasks unless requested", () => {
    const source = makeSource();
    const plan = scanBackup(db, targetPath, source);
    expect(plan.prompts).toHaveLength(0);
    expect(plan.tasks).toHaveLength(0);
    const report = applyImport(db, targetPath, plan);
    expect(report.prompts.inserted).toBe(0);
    expect(report.tasks.inserted).toBe(0);
  });

  test("imports identical content from another project and counts skips", () => {
    addObservation(db, { project: "alpha", title: "same note", body: "same body" });
    const sourcePath = join(directory, "cross-project.db");
    const source = openDb(sourcePath);
    addObservation(source, { project: "beta", title: "same note", body: "same body" });
    addObservation(source, { project: "beta", title: "other note", body: "other body" });
    source.close();

    const plan = scanBackup(db, targetPath, sourcePath);
    expect(plan.observations).toHaveLength(2);
    expect(plan.counts.observations.skipped).toBe(0);

    const report = applyImport(db, targetPath, plan);
    expect(report.observations.inserted).toBe(2);
    expect(
      db
        .query<{ n: number }, []>(
          "SELECT count(*) AS n FROM observations WHERE project = 'beta'",
        )
        .get()?.n,
    ).toBe(2);
  });

  test("imports project aliases by default and skips duplicates", () => {
    const sourcePath = join(directory, "aliases.db");
    const source = openDb(sourcePath);
    linkProject(source, "old-key#1", "new-key#2");
    source.close();

    const plan = scanBackup(db, targetPath, sourcePath);
    expect(plan.counts.aliases.inserted).toBe(1);
    expect(plan.overrides).toHaveLength(0);

    const report = applyImport(db, targetPath, plan);
    expect(report.aliases.inserted).toBe(1);
    expect(
      db
        .query<{ project: string }, [string]>(
          "SELECT project FROM project_aliases WHERE alias = ?",
        )
        .get("old-key#1")?.project,
    ).toBe("new-key#2");

    const again = scanBackup(db, targetPath, sourcePath);
    expect(again.counts.aliases.skipped).toBe(1);
    expect(again.aliases).toHaveLength(0);
  });

  test("imports project overrides only when requested", () => {
    const sourcePath = join(directory, "overrides.db");
    const source = openDb(sourcePath);
    setProjectOverride(source, directory, "custom-project");
    source.close();

    const without = scanBackup(db, targetPath, sourcePath);
    expect(without.counts.overrides.inserted).toBe(0);
    expect(applyImport(db, targetPath, without).overrides.inserted).toBe(0);

    const withOverrides = scanBackup(db, targetPath, sourcePath, { withOverrides: true });
    expect(withOverrides.counts.overrides.inserted).toBe(1);
    const report = applyImport(db, targetPath, withOverrides);
    expect(report.overrides.inserted).toBe(1);
    expect(listProjectOverrides(db)).toMatchObject([{ project: "custom-project" }]);
  });

  test("skips overrides for directories that no longer exist", () => {
    const sourcePath = join(directory, "missing-overrides.db");
    const source = openDb(sourcePath);
    setProjectOverride(source, join(directory, "removed-directory"), "gone");
    source.close();

    const plan = scanBackup(db, targetPath, sourcePath, { withOverrides: true });
    expect(plan.counts.overrides.inserted).toBe(0);
    expect(plan.warnings.join("\n")).toContain("direktori tidak ada");
  });

  test("skips aliases that would create a project cycle", () => {
    linkProject(db, "new-key", "old-key");
    const sourcePath = join(directory, "cycle.db");
    const source = openDb(sourcePath);
    linkProject(source, "old-key", "new-key");
    source.close();

    const plan = scanBackup(db, targetPath, sourcePath);
    expect(plan.aliases).toHaveLength(0);
    expect(plan.counts.aliases.skipped).toBe(1);
    expect(plan.warnings.join("\n")).toContain("siklus project");
    applyImport(db, targetPath, plan);
    expect(
      db
        .query<{ project: string }, [string]>(
          "SELECT project FROM project_aliases WHERE alias = ?",
        )
        .get("old-key")?.project,
    ).toBeUndefined();
  });

  test("skips an override whose path is a file", () => {
    const filePath = join(directory, "not-a-directory");
    writeFileSync(filePath, "x");
    const sourcePath = join(directory, "file-override.db");
    const source = openDb(sourcePath);
    setProjectOverride(source, filePath, "bad");
    source.close();

    const plan = scanBackup(db, targetPath, sourcePath, { withOverrides: true });
    expect(plan.counts.overrides.inserted).toBe(0);
    expect(plan.warnings.join("\n")).toContain("direktori tidak ada");
  });

  test("revalidates aliases against the live target before applying", () => {
    const sourcePath = join(directory, "late-cycle.db");
    const source = openDb(sourcePath);
    linkProject(source, "old-key", "new-key");
    source.close();

    const plan = scanBackup(db, targetPath, sourcePath);
    expect(plan.aliases).toHaveLength(1);
    linkProject(db, "new-key", "old-key");

    const report = applyImport(db, targetPath, plan);
    expect(report.aliases.inserted).toBe(0);
    expect(report.aliases.skipped).toBe(1);
    expect(report.warnings.join("\n")).toContain("siklus project");
  });

  test("serializes concurrent alias imports and keeps the graph acyclic", async () => {
    const sourcePaths = [join(directory, "cycle-a.db"), join(directory, "cycle-b.db")];
    const aliasPairs = [
      ["cycle-a", "cycle-b"],
      ["cycle-b", "cycle-a"],
    ] as const;
    for (const [index, sourcePath] of sourcePaths.entries()) {
      const source = openDb(sourcePath);
      const pair = aliasPairs[index]!;
      linkProject(source, pair[0], pair[1]);
      source.close();
    }

    const readyPaths = sourcePaths.map((_, index) => join(directory, `ready-${index}`));
    const resultPaths = sourcePaths.map((_, index) => join(directory, `result-${index}.json`));
    const gatePath = join(directory, "release-imports");
    const runner = join(directory, "concurrent-import.ts");
    writeFileSync(
      runner,
      [
        'import { existsSync, writeFileSync } from "node:fs";',
        `import { openDb } from ${JSON.stringify(join(import.meta.dir, "..", "src", "db.ts"))};`,
        `import { applyImport, scanBackup } from ${JSON.stringify(join(import.meta.dir, "..", "src", "import-backup.ts"))};`,
        "const [targetPath, sourcePath, readyPath, resultPath, gatePath] = process.argv.slice(2);",
        "if (!targetPath || !sourcePath || !readyPath || !resultPath || !gatePath) throw new Error('missing worker arguments');",
        "const target = openDb(targetPath);",
        "try {",
        "  const plan = scanBackup(target, targetPath, sourcePath);",
        "  if (plan.aliases.length !== 1) throw new Error('expected one planned alias');",
        "  writeFileSync(readyPath, 'ready');",
        "  const deadline = Date.now() + 10000;",
        "  while (!existsSync(gatePath)) {",
        "    if (Date.now() > deadline) throw new Error('import gate timed out');",
        "    await Bun.sleep(5);",
        "  }",
        "  const report = applyImport(target, targetPath, plan);",
        "  writeFileSync(resultPath, JSON.stringify(report.aliases));",
        "} finally { target.close(); }",
      ].join("\n"),
    );

    const workers = sourcePaths.map((sourcePath, index) =>
      Bun.spawn({
        cmd: [
          process.execPath,
          runner,
          targetPath,
          sourcePath,
          readyPaths[index]!,
          resultPaths[index]!,
          gatePath,
        ],
        stdout: "pipe",
        stderr: "pipe",
      }),
    );
    const deadline = Date.now() + 10000;
    while (!readyPaths.every(existsSync) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const bothPlannedAgainstSameTarget = readyPaths.every(existsSync);
    writeFileSync(gatePath, "release");
    const exitCodes = await Promise.all(workers.map((worker) => worker.exited));

    expect(bothPlannedAgainstSameTarget).toBe(true);
    expect(exitCodes).toEqual([0, 0]);
    const reports = resultPaths.map((path) =>
      JSON.parse(readFileSync(path, "utf8")) as { inserted: number; skipped: number },
    );
    expect(reports.reduce((total, report) => total + report.inserted, 0)).toBe(1);
    expect(reports.reduce((total, report) => total + report.skipped, 0)).toBe(1);
    expect(listProjectAliases(db)).toHaveLength(1);
  });

  test("rejects an unknown task status from a backup", () => {
    const sourcePath = join(directory, "bad-status.db");
    const source = openDb(sourcePath);
    const id = addTask(source, {
      project: "source",
      title: "bad status",
      manual: true,
      cwd: directory,
    });
    source.run("UPDATE tasks SET status = 'closed' WHERE id = ?", [id]);
    source.close();

    const plan = scanBackup(db, targetPath, sourcePath, { withTasks: true });
    expect(plan.tasks).toHaveLength(0);
    expect(plan.skippedRows).toBe(1);
    expect(plan.warnings.join("\n")).toContain("status tidak dikenal");
  });

  test("rejects a non-SQLite or incomplete backup", () => {
    const invalid = join(directory, "invalid.db");
    writeFileSync(invalid, "not sqlite");
    expect(() => scanBackup(db, targetPath, invalid)).toThrow();

    const incomplete = join(directory, "incomplete.db");
    const broken = new Database(incomplete, { create: true });
    broken.run("CREATE TABLE notes (title TEXT)");
    broken.close();
    expect(() => scanBackup(db, targetPath, incomplete)).toThrow("tabel");
  });
});
