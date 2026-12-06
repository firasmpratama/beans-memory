#!/usr/bin/env bun
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { openDb, resolveDbPath } from "./db";
import { handleHook } from "./hooks";
import { applyImport, scanBackup } from "./import-backup";
import { install, TARGETS, uninstall } from "./install";
import {
  claimLegacyOrphans,
  clearProjectOverride,
  linkProject,
  listProjectAliases,
  listProjectOverrides,
  projectKey,
  resolveProjectForDirectory,
  setProjectOverride,
  unlinkProject,
} from "./project";
import { createBackup, listBackups, pruneBackups } from "./backup";
import { readHookErrors, recordHookError } from "./diagnostics";
import { listProjects } from "./projects";
import {
  addObservation,
  getObservations,
  recentObservations,
  searchObservations,
  stats,
} from "./repo";
import {
  addTask,
  checkTasks,
  doneTask,
  forceTask,
  listTasks,
  removeTask,
  reportTasks,
} from "./tasks";
import { localDate, localStamp } from "./time";

type Parsed = {
  positional: string[];
  flags: Record<string, string | boolean>;
};

function parse(argv: string[]): Parsed {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) {
      continue;
    }
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const [rawKey, inline] = token.slice(2).split("=", 2);
    const key = (rawKey ?? "").trim();
    const next = argv[index + 1];
    if (inline !== undefined) {
      flags[key] = inline;
    } else if (next !== undefined && !next.startsWith("--")) {
      flags[key] = next;
      index += 1;
    } else {
      flags[key] = true;
    }
  }
  return { positional, flags };
}

function list(value: string | boolean | undefined): string[] {
  if (typeof value !== "string" || !value.trim()) return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function usage(): never {
  console.error(
    [
      "Usage:",
      "  beans-memory search <query> [--limit=N] [--type=T] [--json]",
      "  beans-memory get <id...> [--json]",
      "  beans-memory note --title <title> (--body <text> | --stdin) [--type=T] [--files a,b] [--concepts x,y]",
      "  beans-memory recent [--limit=N] [--json]",
      "  beans-memory stats [--json]",
      "  beans-memory projects [--json]",
      "  beans-memory project link <alias> <project>",
      "  beans-memory project unlink <alias>",
      "  beans-memory project list [--json]",
      "  beans-memory project use <name>",
      "  beans-memory project reset",
      "  beans-memory project overrides [--json]",
      "  beans-memory doctor [--json]",
      "  beans-memory task add <title> (--check <command> | --manual) [--cwd <dir>]",
      "  beans-memory task list [--json]",
      "  beans-memory task check [id...] [--json]",
      "  beans-memory task done <id>",
      "  beans-memory task force <id> --reason <text>",
      "  beans-memory task rm <id>",
      "  beans-memory task report [--json]",
      "  beans-memory backup [--json]",
      "  beans-memory backup list [--json]",
      "  beans-memory backup prune --keep <n> [--include-pre-import] [--json]",
      "  beans-memory import --from <backup.db> [--apply] [--with-prompts] [--with-tasks] [--with-overrides] [--source-project a,b] [--json]",
      "  beans-memory hook --client <claude|codex|gemini> --event <prompt|tool|session-start>",
      "  beans-memory install [--opencode] [--claude] [--codex] [--gemini] [--hermes] [--all] [--uninstall] [--dry-run]",
      "",
      "Global: --db <path>, --project <name>",
      "Env: MEMORY_DB, MEMORY_PROJECT",
    ].join("\n"),
  );
  process.exit(1);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of Bun.stdin.stream()) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

const { positional, flags } = parse(process.argv.slice(2));
const command = positional.shift();

if (!command) usage();

if (command === "install") {
  const selectedTargets = TARGETS.filter((target) => flags[target] === true);
  const targets = flags.all === true ? [...TARGETS] : selectedTargets;
  try {
    const reports =
      flags.uninstall === true
        ? uninstall({
            targets: targets.length > 0 ? targets : undefined,
            dryRun: flags["dry-run"] === true,
          })
        : install({
            targets: targets.length > 0 ? targets : undefined,
            dryRun: flags["dry-run"] === true,
          });
    for (const report of reports) {
      console.log(`${report.target}: ${report.status} · ${report.detail}`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
  process.exit();
}

if (command === "hook") {
  let handle: ReturnType<typeof openDb> | undefined;
  const errorPath = typeof flags.db === "string" ? flags.db : resolveDbPath();
  try {
    const client = typeof flags.client === "string" ? flags.client : "";
    const event = typeof flags.event === "string" ? flags.event : "";
    if (!["claude", "codex", "gemini"].includes(client)) {
      throw new Error("client hook harus claude, codex, atau gemini");
    }
    if (!["prompt", "tool", "session-start"].includes(event)) {
      throw new Error("event hook harus prompt, tool, atau session-start");
    }
    const raw = await readStdin();
    const payload = JSON.parse(raw) as Record<string, unknown>;
    const hookDbPath = typeof flags.db === "string" ? flags.db : resolveDbPath();
    handle = openDb(hookDbPath);
    const explicit = typeof flags.project === "string" ? flags.project : process.env.MEMORY_PROJECT?.trim();
    const directory = typeof payload.cwd === "string" ? payload.cwd : process.cwd();
    const project = resolveProjectForDirectory(handle, directory, explicit);
    if (project === projectKey(directory)) claimLegacyOrphans(handle, directory);
    const result = handleHook(handle, {
      client: client as "claude" | "codex" | "gemini",
      event: event as "prompt" | "tool" | "session-start",
      payload,
      project,
    });
    if (result.output) process.stdout.write(`${JSON.stringify(result.output)}\n`);
  } catch (error) {
    // Hook failure must not block the host agent.
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[memory] hook: ${message}`);
    recordHookError(
      errorPath,
      `client=${String(flags.client ?? "?")} event=${String(flags.event ?? "?")} ${message}`,
    );
  } finally {
    try {
      handle?.close();
    } catch {
      // ignore
    }
  }
  process.exit(0);
}

const readOnlyResolve =
  command === "doctor" || (command === "import" && flags.apply !== true);
const dbPath =
  typeof flags.db === "string"
    ? flags.db
    : resolveDbPath(process.cwd(), undefined, !readOnlyResolve, !readOnlyResolve);
const explicitProject =
  (typeof flags.project === "string" && flags.project.trim()) ||
  process.env.MEMORY_PROJECT?.trim();
let project = explicitProject || projectKey(process.cwd());
const json = flags.json === true;
const limit = Number(typeof flags.limit === "string" ? flags.limit : 10);

function print(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function printImportPlan(plan: ReturnType<typeof scanBackup>): void {
  if (json) {
    print(plan);
    return;
  }
  console.log(`Dry-run import dari ${plan.source}`);
  console.log(
    `Sessions: +${plan.counts.sessions.inserted} (${plan.counts.sessions.skipped} sudah ada)`,
  );
  console.log(
    `Notes: +${plan.counts.observations.inserted} (${plan.counts.observations.skipped} sudah ada)`,
  );
  console.log(
    `Prompts: +${plan.counts.prompts.inserted} (${plan.counts.prompts.skipped} sudah ada)`,
  );
  console.log(`Tasks: +${plan.counts.tasks.inserted} (${plan.counts.tasks.skipped} sudah ada)`);
  console.log(
    `Aliases: +${plan.counts.aliases.inserted} (${plan.counts.aliases.skipped} sudah ada)`,
  );
  if (plan.options.withOverrides) {
    console.log(
      `Overrides: +${plan.counts.overrides.inserted} (${plan.counts.overrides.skipped} dilewati)`,
    );
  }
  if (plan.skippedRows > 0) console.log(`Dilewati: ${plan.skippedRows} baris tidak valid`);
  for (const warning of plan.warnings) console.log(`  ${warning}`);
  if (plan.tasksToCheck.length > 0) {
    console.log("Check command yang akan masuk:");
    for (const command of plan.tasksToCheck) console.log(`  ${command}`);
  }
  console.log("Jalankan ulang dengan --apply untuk menulis.");
}

function printDoctor(db: Database, dbPath: string, project: string): void {
  const schemaVersion =
    db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
  const backups = listBackups(dbPath);
  const errors = readHookErrors(dbPath);
  const value = stats(db, project);
  const report = {
    dbPath,
    project,
    memoryProjectEnv: process.env.MEMORY_PROJECT?.trim() ?? null,
    schemaVersion,
    observations: value.observations,
    prompts: value.prompts,
    sessions: value.sessions,
    projects: listProjects(db).length,
    backups: backups.length,
    latestBackup: backups[0]?.path ?? null,
    hookErrors: errors,
  };
  if (json) {
    print(report);
    return;
  }
  console.log(`DB: ${report.dbPath}`);
  console.log(`Project: ${report.project}`);
  if (report.memoryProjectEnv) console.log(`MEMORY_PROJECT: ${report.memoryProjectEnv}`);
  console.log(`Schema: v${report.schemaVersion}`);
  console.log(
    `Data: ${report.observations} catatan, ${report.prompts} prompt, ${report.sessions} sesi, ${report.projects} project`,
  );
  console.log(`Backup: ${report.backups} file; terbaru ${report.latestBackup ?? "belum ada"}`);
  console.log(
    errors.length === 0 ? "Hook errors: tidak ada" : `Hook errors terakhir:\n${errors.join("\n")}`,
  );
}

if (command === "doctor") {
  const target = existsSync(dbPath) ? new Database(dbPath, { readonly: true }) : openDb(":memory:");
  try {
    printDoctor(
      target,
      dbPath,
      resolveProjectForDirectory(target, process.cwd(), explicitProject, false),
    );
  } finally {
    target.close();
  }
  process.exit(0);
}

if (command === "import" && flags.apply !== true) {
  const from = typeof flags.from === "string" ? flags.from : "";
  if (!from) usage();
  const target = existsSync(dbPath) ? new Database(dbPath, { readonly: true }) : openDb(":memory:");
  try {
    const plan = scanBackup(target, dbPath, from, {
      withPrompts: flags["with-prompts"] === true,
      withTasks: flags["with-tasks"] === true,
      withOverrides: flags["with-overrides"] === true,
      projects: list(flags["source-project"]),
    });
    printImportPlan(plan);
  } finally {
    target.close();
  }
  process.exit(0);
}

const db = openDb(dbPath);
project = resolveProjectForDirectory(db, process.cwd(), explicitProject);
if (project === projectKey(process.cwd())) claimLegacyOrphans(db, process.cwd());

try {
  if (command === "search") {
    const query = positional.join(" ").trim();
    if (!query) usage();
    const rows = searchObservations(db, {
      project,
      query,
      limit,
      type: typeof flags.type === "string" ? flags.type : undefined,
    });
    if (json) print(rows);
    else if (rows.length === 0) console.log("Tidak ada catatan yang cocok.");
    else
      for (const row of rows) {
        const snippet = row.snip ? ` | ${row.snip.replace(/\s+/g, " ").slice(0, 160)}` : "";
        console.log(`#${row.id} · ${localDate(row.created_at)} · ${row.type} · ${row.title}${snippet}`);
      }
  } else if (command === "get") {
    const ids = positional.map((id) => Number(id)).filter(Number.isFinite);
    if (ids.length === 0) usage();
    const rows = getObservations(db, ids);
    if (json) print(rows);
    else if (rows.length === 0) console.log("Catatan tidak ditemukan.");
    else
      for (const row of rows) {
        console.log(`# ${row.title} (#${row.id})`);
        console.log(`Tanggal: ${localStamp(row.created_at)} · Tipe: ${row.type}`);
        if (row.files.length > 0) console.log(`File: ${row.files.join(", ")}`);
        console.log("");
        console.log(row.body);
        console.log("");
      }
  } else if (command === "note") {
    const title = typeof flags.title === "string" ? flags.title : "";
    if (!title) usage();
    const body = flags.stdin === true ? await readStdin() : typeof flags.body === "string" ? flags.body : "";
    const result = addObservation(db, {
      project,
      title,
      body,
      type: typeof flags.type === "string" ? flags.type : "note",
      files: list(flags.files),
      concepts: list(flags.concepts),
      source: "agent",
    });
    if (json) print(result);
    else
      console.log(
        result.inserted
          ? `Catatan tersimpan sebagai #${result.id}.`
          : `Catatan identik sudah ada sebagai #${result.id}.`,
      );
  } else if (command === "recent") {
    const rows = recentObservations(db, project, limit);
    if (json) print(rows);
    else if (rows.length === 0) console.log("Belum ada catatan.");
    else
      for (const row of rows) {
        console.log(`#${row.id} · ${localDate(row.created_at)} · ${row.type} · ${row.title}`);
      }
  } else if (command === "stats") {
    const value = stats(db, project);
    if (json) print(value);
    else
      console.log(
        `Project ${project}: ${value.observations} catatan, ${value.prompts} prompt, ${value.sessions} sesi. Catatan terakhir: ${
          value.lastObservation ? localStamp(value.lastObservation) : "belum ada"
        }.`,
      );
  } else if (command === "projects") {
    const rows = listProjects(db);
    if (json) print(rows);
    else
      for (const row of rows) {
        const legacy = row.legacy ? " (legacy)" : "";
        const last = row.lastObservation ? ` · terakhir ${localStamp(row.lastObservation)}` : "";
        console.log(
          `${row.project}${legacy} · ${row.observations} catatan · ${row.prompts} prompt · ${row.sessions} sesi · ${row.tasks} task${last}`,
        );
      }
  } else if (command === "project") {
    const action = positional.shift();
    if (action === "link") {
      const alias = positional[0];
      const target = positional[1];
      if (!alias || !target) usage();
      linkProject(db, alias, target);
      if (json) print({ alias, project: target });
      else console.log(`Alias ${alias} -> ${target}`);
    } else if (action === "unlink") {
      const alias = positional[0];
      if (!alias) usage();
      const removed = unlinkProject(db, alias);
      if (json) print({ removed });
      else console.log(removed ? `Alias ${alias} dihapus.` : `Alias ${alias} tidak ditemukan.`);
      if (!removed) process.exitCode = 1;
    } else if (action === "list") {
      const rows = listProjectAliases(db);
      if (json) print(rows);
      else if (rows.length === 0) console.log("Belum ada alias.");
      else for (const row of rows) console.log(`${row.alias} -> ${row.project}`);
    } else if (action === "use") {
      const name = positional[0];
      if (!name) usage();
      setProjectOverride(db, process.cwd(), name);
      if (json) print({ directory: process.cwd(), project: name });
      else console.log(`Project untuk ${process.cwd()} diset ke ${name}.`);
    } else if (action === "reset") {
      const removed = clearProjectOverride(db, process.cwd());
      if (json) print({ removed });
      else console.log(removed ? "Project override dihapus." : "Tidak ada project override.");
    } else if (action === "overrides") {
      const rows = listProjectOverrides(db);
      if (json) print(rows);
      else if (rows.length === 0) console.log("Belum ada override.");
      else for (const row of rows) console.log(`${row.directory} -> ${row.project}`);
    } else {
      usage();
    }
  } else if (command === "backup") {
    const action = positional.shift();
    if (action === "list") {
      const rows = listBackups(dbPath);
      if (json) print(rows);
      else if (rows.length === 0) console.log("Belum ada backup.");
      else
        for (const row of rows) {
          console.log(
            `${row.path} · ${row.size} bytes · ${new Date(row.mtime).toISOString()} · ${row.kind}`,
          );
        }
    } else if (action === "prune") {
      const keep = Number(flags.keep);
      if (!Number.isFinite(keep)) usage();
      const removed = pruneBackups(dbPath, keep, flags["include-pre-import"] === true);
      if (json) print({ removed });
      else if (removed.length === 0) console.log("Tidak ada backup yang dihapus.");
      else for (const path of removed) console.log(`Dihapus: ${path}`);
    } else if (action !== undefined) {
      usage();
    } else {
      const result = createBackup(db, dbPath, "manual");
      if (json) print(result);
      else console.log(`Backup: ${result.path} (${result.size} bytes)`);
    }
  } else if (command === "import") {
    const from = typeof flags.from === "string" ? flags.from : "";
    if (!from) usage();
    const plan = scanBackup(db, dbPath, from, {
      withPrompts: flags["with-prompts"] === true,
      withTasks: flags["with-tasks"] === true,
      withOverrides: flags["with-overrides"] === true,
      projects: list(flags["source-project"]),
    });
    const report = applyImport(db, dbPath, plan);
    if (json) print(report);
    else
      console.log(
        `Import selesai. Notes +${report.observations.inserted}, sessions +${report.sessions.inserted}, prompts +${report.prompts.inserted}, tasks +${report.tasks.inserted}, aliases +${report.aliases.inserted}, overrides +${report.overrides.inserted}, dilewati ${report.skippedRows}. Safety backup: ${report.safetyBackup}`,
      );
  } else if (command === "task") {
    const taskCommand = positional.shift();
    if (!taskCommand) usage();

    if (taskCommand === "add") {
      const title = positional.join(" ").trim();
      if (!title) usage();
      const check = typeof flags.check === "string" ? flags.check : undefined;
      const id = addTask(db, {
        project,
        title,
        check,
        manual: flags.manual === true,
        cwd: typeof flags.cwd === "string" ? flags.cwd : process.cwd(),
      });
      if (json) print({ id });
      else console.log(`Task #${id} ditambahkan.`);
    } else if (taskCommand === "list") {
      const rows = listTasks(db, project);
      if (json) print(rows);
      else if (rows.length === 0) console.log("Belum ada task.");
      else
        for (const task of rows) {
          console.log(`#${task.id} ${task.status} · ${task.title}`);
        }
    } else if (taskCommand === "check") {
      const ids = positional.map((id) => Number(id)).filter(Number.isFinite);
      if (positional.length > 0 && ids.length !== positional.length) usage();
      const rows = await checkTasks(db, project, ids.length > 0 ? ids : undefined);
      if (json) print(rows);
      else if (rows.length === 0) console.log("Tidak ada task yang perlu dicek.");
      else for (const task of rows) console.log(`#${task.id} ${task.status} · ${task.title}`);
      if (rows.some((task) => task.status === "failed")) process.exitCode = 1;
    } else if (taskCommand === "done") {
      const id = Number(positional[0]);
      if (!Number.isFinite(id)) usage();
      const task = doneTask(db, id, project);
      if (json) print(task);
      else console.log(`Task #${id} selesai.`);
    } else if (taskCommand === "force") {
      const id = Number(positional[0]);
      const reason = typeof flags.reason === "string" ? flags.reason : "";
      if (!Number.isFinite(id) || !reason.trim()) usage();
      const task = forceTask(db, id, project, reason);
      if (json) print(task);
      else console.log(`Task #${id} forced · ${task?.forceReason}`);
    } else if (taskCommand === "rm") {
      const id = Number(positional[0]);
      if (!Number.isFinite(id)) usage();
      const removed = removeTask(db, id, project);
      if (json) print({ removed });
      else console.log(removed ? `Task #${id} dihapus.` : `Task #${id} tidak ditemukan.`);
      if (!removed) process.exitCode = 1;
    } else if (taskCommand === "report") {
      const report = reportTasks(db, project);
      if (json) print(report);
      else {
        console.log(
          `Task ${project}: ${report.done}/${report.total} selesai, ${report.open} terbuka.`,
        );
        for (const task of report.tasks) {
          const reason = task.forceReason ? ` · ${task.forceReason}` : "";
          console.log(`#${task.id} ${task.status} · ${task.title}${reason}`);
        }
      }
      process.exitCode = report.open > 0 ? 1 : 0;
    } else {
      usage();
    }
  } else {
    usage();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  db.close();
}
