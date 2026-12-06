import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db";
import {
  addTask,
  checkTask,
  checkTasks,
  doneTask,
  forceTask,
  killActiveChecks,
  listTasks,
  removeTask,
  reportTasks,
} from "../src/tasks";

let directory: string;
let db: ReturnType<typeof openDb>;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "beans-memory-tasks-"));
  db = openDb(join(directory, "memory.db"));
});

afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

const pass = 'bun -e "process.exit(0)"';
const fail = 'bun -e "console.error(\'failure-output\'); process.exit(7)"';

describe("task ledger", () => {
  test("passes a task only when its check exits zero", async () => {
    const id = addTask(db, {
      project: "demo",
      title: "tests pass",
      check: pass,
      cwd: directory,
    });
    expect(id).toBeGreaterThan(0);

    const [task] = await checkTasks(db, "demo");
    expect(task?.status).toBe("passed");
    expect(task?.checkedAt).not.toBeNull();
    expect(reportTasks(db, "demo").open).toBe(0);
  });

  test("records a failed check and keeps it open", async () => {
    addTask(db, {
      project: "demo",
      title: "tests fail",
      check: fail,
      cwd: directory,
    });

    const [task] = await checkTasks(db, "demo");
    expect(task?.status).toBe("failed");
    expect(task?.output).toContain("failure-output");

    const report = reportTasks(db, "demo");
    expect(report.open).toBe(1);
    expect(report.tasks[0]?.status).toBe("failed");
  });

  test("stores the check output", async () => {
    addTask(db, {
      project: "demo",
      title: "prints output",
      check: 'bun -e "console.log(\'checked-output\')"',
      cwd: directory,
    });

    const [task] = await checkTasks(db, "demo");
    expect(task?.output).toContain("checked-output");
  });

  test("keeps a passing check when output is larger than the buffer", async () => {
    addTask(db, {
      project: "demo",
      title: "large output",
      check: 'bun -e "for (let i = 0; i < 3000; i++) console.log(\'x\'.repeat(80))"',
      cwd: directory,
    });

    const [task] = await checkTasks(db, "demo");
    expect(task?.status).toBe("passed");
    expect(task?.output?.length).toBeLessThanOrEqual(4000);
  });

  test("marks a check that exceeds its timeout as failed", async () => {
    const id = addTask(db, {
      project: "demo",
      title: "timed check",
      check: `"${process.execPath}" -e "setTimeout(()=>{},5000)"`,
      cwd: directory,
    });
    const task = listTasks(db, "demo").find((item) => item.id === id);
    expect(task).toBeDefined();

    const checked = await checkTask(db, task!, 100);

    expect(checked.status).toBe("failed");
    expect(checked.checkedAt).not.toBeNull();
  });

  test("manual tasks are closed by hand, check tasks are not", () => {
    const manual = addTask(db, {
      project: "demo",
      title: "call accountant",
      manual: true,
      cwd: directory,
    });
    const checked = addTask(db, {
      project: "demo",
      title: "build passes",
      check: pass,
      cwd: directory,
    });

    expect(doneTask(db, manual, "demo")?.status).toBe("passed");
    expect(() => doneTask(db, checked, "demo")).toThrow("task ini punya check");
    expect(reportTasks(db, "demo").open).toBe(1);
  });

  test("force marks a task forced and records the reason", async () => {
    const id = addTask(db, {
      project: "demo",
      title: "flaky check",
      check: fail,
      cwd: directory,
    });

    await checkTasks(db, "demo");
    const forced = forceTask(db, id, "demo", "dijalankan manual di CI lain");
    expect(forced?.status).toBe("forced");
    expect(forced?.forceReason).toBe("dijalankan manual di CI lain");
    expect(reportTasks(db, "demo").open).toBe(0);
  });

  test("rechecks only open tasks by default and accepts explicit ids", async () => {
    addTask(db, { project: "demo", title: "first", check: pass, cwd: directory });
    const second = addTask(db, { project: "demo", title: "second", check: pass, cwd: directory });

    expect(await checkTasks(db, "demo")).toHaveLength(2);
    expect(await checkTasks(db, "demo")).toHaveLength(0);
    expect(await checkTasks(db, "demo", [second])).toHaveLength(1);
  });

  test("keeps projects isolated and removes tasks", () => {
    const id = addTask(db, {
      project: "alpha",
      title: "alpha task",
      manual: true,
      cwd: directory,
    });
    addTask(db, { project: "beta", title: "beta task", manual: true, cwd: directory });

    expect(listTasks(db, "alpha")).toHaveLength(1);
    expect(listTasks(db, "beta")).toHaveLength(1);
    expect(removeTask(db, id, "alpha")).toBe(true);
    expect(removeTask(db, id, "alpha")).toBe(false);
    expect(listTasks(db, "alpha")).toHaveLength(0);
  });

  test("rejects tasks without a check and without manual mode", () => {
    expect(() => addTask(db, { project: "demo", title: "no check", cwd: directory })).toThrow(
      "--check atau --manual",
    );
  });

  test("rejects explicit ids that are missing or manual", async () => {
    const manual = addTask(db, {
      project: "demo",
      title: "manual",
      manual: true,
      cwd: directory,
    });

    await expect(checkTasks(db, "demo", [999])).rejects.toThrow("tidak ditemukan");
    await expect(checkTasks(db, "demo", [manual])).rejects.toThrow("tidak punya check");
  });

  if (process.platform !== "win32") {
    test("does not wait for a background child holding the pipe", async () => {
      addTask(db, {
        project: "demo",
        title: "background child",
        check: "sleep 2 &",
        cwd: directory,
      });

      const started = Date.now();
      const [task] = await checkTasks(db, "demo");
      expect(task?.status).toBe("passed");
      expect(Date.now() - started).toBeLessThan(1500);
    });

    test("killActiveChecks stops a running check before it can write", async () => {
      const marker = join(directory, "marker");
      const id = addTask(db, {
        project: "demo",
        title: "long check",
        check: `sleep 2 && touch "${marker}"`,
        cwd: directory,
      });
      const task = listTasks(db, "demo").find((item) => item.id === id);
      expect(task).toBeDefined();

      const running = checkTask(db, task!, 10_000);
      await Bun.sleep(100);
      killActiveChecks();
      await running;
      await Bun.sleep(300);

      expect(existsSync(marker)).toBe(false);
    });
  }
});
