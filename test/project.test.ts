import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db";
import { observationHash } from "../src/hash";
import { addObservation } from "../src/repo";
import {
  claimLegacyOrphans,
  migrateLegacyProjects,
  projectKey,
  resolveProject,
} from "../src/project";

const directory = mkdtempSync(join(tmpdir(), "beans-memory-project-"));
const first = join(directory, "first", "api");
const second = join(directory, "second", "api");
const solo = join(directory, "solo-repo");
const claim = join(directory, "claim-legacy");

mkdirSync(first, { recursive: true });
mkdirSync(second, { recursive: true });
mkdirSync(solo, { recursive: true });
mkdirSync(claim, { recursive: true });

afterAll(() => rmSync(directory, { recursive: true, force: true }));

function insertSession(
  db: ReturnType<typeof openDb>,
  id: string,
  project: string,
  sessionDirectory: string,
): void {
  db.run(
    `INSERT INTO sessions (id, project, directory, title, files, started_at)
     VALUES (?, ?, ?, NULL, '[]', ?)`,
    [id, project, sessionDirectory, new Date().toISOString()],
  );
}

function insertObservation(
  db: ReturnType<typeof openDb>,
  project: string,
  title: string,
  contentHash: string,
  sessionID: string | null,
): void {
  db.run(
    `INSERT INTO observations
       (session_id, project, type, title, body, files, concepts, source, content_hash, created_at, created_at_epoch)
     VALUES (?, ?, 'note', ?, ?, '[]', '[]', 'agent', ?, ?, ?)`,
    [
      sessionID,
      project,
      title,
      `${title} body`,
      contentHash,
      new Date().toISOString(),
      Date.now(),
    ],
  );
}

describe("project identity", () => {
  test("keeps same-named directories separate", () => {
    const firstKey = projectKey(first);
    const secondKey = projectKey(second);

    expect(firstKey).toStartWith("api#");
    expect(secondKey).toStartWith("api#");
    expect(firstKey).not.toBe(secondKey);
  });

  test("honors an explicit project override", () => {
    expect(resolveProject(first, { MEMORY_PROJECT: "custom-project" })).toBe("custom-project");
    expect(resolveProject(first, {})).toBe(projectKey(first));
  });

  test("splits legacy session rows by their recorded directory", () => {
    const db = openDb(join(directory, "split.db"));
    insertSession(db, "s1", "api", first);
    insertSession(db, "s2", "api", second);
    insertObservation(db, "api", "note a", "hash-a", "s1");
    insertObservation(db, "api", "note b", "hash-b", "s2");
    insertObservation(db, "api", "unattached", "hash-c", null);
    db.run(
      `INSERT INTO prompts (session_id, project, body, created_at, created_at_epoch)
       VALUES ('s1', 'api', 'prompt a', ?, ?)`,
      [new Date().toISOString(), Date.now()],
    );

    expect(migrateLegacyProjects(db)).toBe(2);

    const observations = db
      .query<{ title: string; project: string }, []>(
        "SELECT title, project FROM observations ORDER BY id",
      )
      .all();
    expect(observations).toEqual([
      { title: "note a", project: projectKey(first) },
      { title: "note b", project: projectKey(second) },
      { title: "unattached", project: "api" },
    ]);

    const prompt = db
      .query<{ project: string }, [string]>("SELECT project FROM prompts WHERE session_id = ?")
      .get("s1");
    expect(prompt?.project).toBe(projectKey(first));

    // The migrated note keeps its dedupe hash under the new project key.
    const duplicate = addObservation(db, {
      project: projectKey(first),
      title: "note a",
      body: "note a body",
    });
    expect(duplicate.inserted).toBe(false);

    expect(migrateLegacyProjects(db)).toBe(0);
    db.close();
  });

  test("moves orphan rows only when one directory owns the legacy name", () => {
    const db = openDb(join(directory, "orphan.db"));
    insertSession(db, "s1", "solo-repo", solo);
    insertObservation(db, "solo-repo", "orphan", "orphan-hash", null);

    expect(migrateLegacyProjects(db)).toBe(1);

    const row = db
      .query<{ project: string }, []>("SELECT project FROM observations WHERE title = 'orphan'")
      .get();
    expect(row?.project).toBe(projectKey(solo));
    db.close();
  });

  test("openDb runs the migration automatically", () => {
    const path = join(directory, "automatic.db");
    const firstDb = openDb(path);
    insertSession(firstDb, "s1", "api", first);
    insertObservation(firstDb, "api", "automatic", "automatic-hash", "s1");
    firstDb.close();

    const reopened = openDb(path);
    const row = reopened
      .query<{ project: string }, []>("SELECT project FROM observations WHERE title = 'automatic'")
      .get();
    expect(row?.project).toBe(projectKey(first));
    reopened.close();
  });

  if (process.platform !== "win32") {
    test("migrates a session recorded through a symlink", () => {
      const link = join(directory, "link-to-first");
      symlinkSync(first, link, "dir");
      const db = openDb(join(directory, "symlink.db"));
      insertSession(db, "s-link", "link-to-first", link);
      insertObservation(db, "link-to-first", "linked", "linked-hash", "s-link");

      expect(migrateLegacyProjects(db)).toBe(1);

      const row = db
        .query<{ project: string }, []>("SELECT project FROM observations WHERE title = 'linked'")
        .get();
      expect(row?.project).toBe(projectKey(first));
      db.close();
    });
  }

  test("leaves a conflicting legacy row under the old key", () => {
    const db = openDb(join(directory, "conflict.db"));
    const key = projectKey(first);
    insertSession(db, "s1", "api", first);
    insertObservation(db, "api", "same note", "legacy-hash", "s1");
    db.run(
      `INSERT INTO observations
         (session_id, project, type, title, body, files, concepts, source, content_hash, created_at, created_at_epoch)
       VALUES (NULL, ?, 'note', 'same note', 'same note body', '[]', '[]', 'agent', ?, ?, ?)`,
      [key, observationHash(key, "same note", "same note body"), new Date().toISOString(), Date.now()],
    );

    expect(migrateLegacyProjects(db)).toBe(1);

    const rows = db
      .query<{ project: string }, []>("SELECT project FROM observations ORDER BY id")
      .all();
    expect(rows).toEqual([{ project: "api" }, { project: key }]);
    db.close();
  });

  test("keeps conflicting legacy data stable across repeated migrations", () => {
    const db = openDb(join(directory, "repeated-conflict.db"));
    const key = projectKey(first);
    const hash = observationHash(key, "same note", "same note body");
    insertSession(db, "s1", "api", first);
    insertObservation(db, "api", "same note", "legacy-hash", "s1");
    insertObservation(db, key, "same note", hash, null);
    db.run(
      `INSERT INTO prompts (session_id, project, body, created_at, created_at_epoch)
       VALUES ('s1', 'api', 'prompt', ?, ?)`,
      [new Date().toISOString(), Date.now()],
    );

    expect(migrateLegacyProjects(db)).toBe(1);
    expect(migrateLegacyProjects(db)).toBe(0);
    expect(migrateLegacyProjects(db)).toBe(0);

    const rows = db
      .query<{ project: string; content_hash: string }, []>(
        "SELECT project, content_hash FROM observations ORDER BY id",
      )
      .all();
    expect(rows).toEqual([
      { project: "api", content_hash: "legacy-hash" },
      { project: key, content_hash: hash },
    ]);
    expect(
      db.query<{ project: string }, [string]>("SELECT project FROM sessions WHERE id = ?").get("s1")
        ?.project,
    ).toBe(key);
    expect(
      db.query<{ project: string }, [string]>("SELECT project FROM prompts WHERE session_id = ?").get("s1")
        ?.project,
    ).toBe(key);
    db.close();
  });

  test("claims legacy orphan rows when the folder name has no competitor", () => {
    const db = openDb(join(directory, "claim.db"));
    insertObservation(db, "claim-legacy", "old cli note", "old-cli-hash", null);

    expect(claimLegacyOrphans(db, claim)).toBe(1);
    const row = db
      .query<{ project: string }, []>(
        "SELECT project FROM observations WHERE title = 'old cli note'",
      )
      .get();
    expect(row?.project).toBe(projectKey(claim));
    expect(claimLegacyOrphans(db, claim)).toBe(0);
    db.close();
  });

  test("does not claim when another directory uses the same name", () => {
    const db = openDb(join(directory, "claim-ambiguous.db"));
    insertSession(db, "s1", "api", first);
    insertSession(db, "s2", "api", second);
    insertObservation(db, "api", "ambiguous old note", "ambiguous-hash", null);

    expect(migrateLegacyProjects(db)).toBe(2);
    expect(claimLegacyOrphans(db, first)).toBe(0);
    const row = db
      .query<{ project: string }, []>(
        "SELECT project FROM observations WHERE title = 'ambiguous old note'",
      )
      .get();
    expect(row?.project).toBe("api");
    db.close();
  });
});
