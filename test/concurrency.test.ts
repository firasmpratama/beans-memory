import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directory = mkdtempSync(join(tmpdir(), "beans-memory-concurrent-"));
const db = join(directory, "memory.db");
const cli = join(import.meta.dir, "..", "src", "cli.ts");

afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe("concurrent writes", () => {
  test("ten CLI writers all open the database and save", async () => {
    const writers = Array.from({ length: 10 }, (_, index) =>
      Bun.spawn({
        cmd: [
          process.execPath,
          cli,
          "note",
          "--title",
          `concurrent ${index}`,
          "--body",
          `body ${index}`,
        ],
        env: { ...process.env, MEMORY_DB: db, MEMORY_PROJECT: "concurrent" },
        stdout: "pipe",
        stderr: "pipe",
      }),
    );

    const codes = await Promise.all(writers.map((writer) => writer.exited));
    expect(codes).toEqual(Array.from({ length: 10 }, () => 0));

    const reader = new Database(db, { readonly: true });
    const count = reader
      .query<{ n: number }, []>("SELECT count(*) AS n FROM observations")
      .get()?.n;
    reader.close();
    expect(count).toBe(10);
  });
});
