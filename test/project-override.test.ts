import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db";
import {
  clearProjectOverride,
  listProjectOverrides,
  projectKey,
  resolveProjectForDirectory,
} from "../src/project";

let directory: string;
let db: ReturnType<typeof openDb>;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "beans-memory-override-"));
  db = openDb(join(directory, "memory.db"));
});

afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

describe("project overrides", () => {
  test("persists an explicit project per directory", () => {
    const first = join(directory, "first");
    const second = join(directory, "second");
    mkdirSync(first);
    mkdirSync(second);

    expect(resolveProjectForDirectory(db, first, "custom")).toBe("custom");
    expect(resolveProjectForDirectory(db, first)).toBe("custom");
    expect(resolveProjectForDirectory(db, second)).toBe(projectKey(second));
    expect(listProjectOverrides(db)).toHaveLength(1);
  });

  test("read-only resolution does not write", () => {
    const first = join(directory, "readonly");
    mkdirSync(first);
    expect(resolveProjectForDirectory(db, first, "temporary", false)).toBe("temporary");
    expect(listProjectOverrides(db)).toHaveLength(0);
  });

  test("clear removes the override", () => {
    const first = join(directory, "clear");
    mkdirSync(first);
    resolveProjectForDirectory(db, first, "custom");
    expect(clearProjectOverride(db, first)).toBe(true);
    expect(clearProjectOverride(db, first)).toBe(false);
    expect(resolveProjectForDirectory(db, first)).toBe(projectKey(first));
  });
});
