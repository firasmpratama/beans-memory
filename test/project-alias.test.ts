import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db";
import {
  linkProject,
  listProjectAliases,
  projectKeys,
  unlinkProject,
} from "../src/project";
import { addObservation, recentObservations, searchObservations, stats } from "../src/repo";
import { addTask, listTasks } from "../src/tasks";

let directory: string;
let db: ReturnType<typeof openDb>;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "beans-memory-alias-"));
  db = openDb(join(directory, "memory.db"));
});

afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

describe("project aliases", () => {
  test("reads notes through an alias", () => {
    addObservation(db, {
      project: "new#1234",
      title: "After move",
      body: "note after folder move",
    });
    linkProject(db, "old#5678", "new#1234");

    expect(projectKeys(db, "new#1234")).toEqual(["new#1234", "old#5678"]);
    expect(searchObservations(db, { project: "old#5678", query: "folder" })).toHaveLength(1);
    expect(recentObservations(db, "old#5678")).toHaveLength(1);
    expect(stats(db, "old#5678").observations).toBe(1);
  });

  test("rejects cycles and can unlink", () => {
    linkProject(db, "a", "b");
    expect(() => linkProject(db, "b", "a")).toThrow("siklus");
    expect(listProjectAliases(db)).toHaveLength(1);

    expect(unlinkProject(db, "a")).toBe(true);
    expect(unlinkProject(db, "a")).toBe(false);
    expect(searchObservations(db, { project: "a", query: "anything" })).toHaveLength(0);
  });

  test("follows transitive alias chains", () => {
    db.run(
      `INSERT INTO project_aliases (alias, project, created_at)
       VALUES ('old#1', 'middle#2', ?), ('middle#2', 'new#3', ?)`,
      [new Date().toISOString(), new Date().toISOString()],
    );
    addObservation(db, { project: "old#1", title: "chained note", body: "chain body" });

    expect(projectKeys(db, "new#3").sort()).toEqual(["middle#2", "new#3", "old#1"]);
    expect(searchObservations(db, { project: "new#3", query: "chain" })).toHaveLength(1);
  });

  test("tasks follow project aliases", () => {
    addTask(db, {
      project: "old#1",
      title: "old task",
      manual: true,
      cwd: directory,
    });
    linkProject(db, "old#1", "new#2");
    addTask(db, {
      project: "new#2",
      title: "new task",
      manual: true,
      cwd: directory,
    });

    expect(listTasks(db, "old#1")).toHaveLength(2);
    expect(listTasks(db, "new#2")).toHaveLength(2);
  });

  test("rebuilds FTS when upgrading a version-0 database", () => {
    const path = join(directory, "legacy.db");
    const first = openDb(path);
    addObservation(first, { project: "legacy#1", title: "old searchable", body: "needle" });
    first.run("DROP TRIGGER IF EXISTS observations_ai");
    first.run("DROP TRIGGER IF EXISTS observations_ad");
    first.run("DROP TRIGGER IF EXISTS observations_au");
    first.run("DROP TABLE observations_fts");
    first.run("PRAGMA user_version = 0");
    first.close();

    const reopened = openDb(path);
    try {
      expect(searchObservations(reopened, { project: "legacy#1", query: "needle" })).toHaveLength(1);
    } finally {
      reopened.close();
    }
  });
});
