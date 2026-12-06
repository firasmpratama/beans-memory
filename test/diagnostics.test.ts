import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hookErrorLogPath, readHookErrors, recordHookError } from "../src/diagnostics";

const directory = mkdtempSync(join(tmpdir(), "beans-memory-diagnostics-"));
const dbPath = join(directory, "memory.db");

afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe("diagnostics", () => {
  test("records and reads recent hook errors without secrets", () => {
    recordHookError(dbPath, "client=codex event=prompt database is locked");
    recordHookError(dbPath, "client=claude event=tool permission denied");

    expect(hookErrorLogPath(dbPath)).toStartWith(directory);
    expect(readHookErrors(dbPath, 1)[0]).toContain("permission denied");
    expect(readHookErrors(dbPath)).toHaveLength(2);
  });
});
