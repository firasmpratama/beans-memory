import type { Database } from "bun:sqlite";
import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import {
  addTask,
  checkTasks,
  doneTask,
  listTasks,
  reportTasks,
  type Task,
} from "./tasks";

export const TASK_TOOL_DEFS = [
  {
    name: "memory_task_add",
    description:
      "Tambah task untuk project ini. Pakai --check untuk task yang bisa diverifikasi command, atau manual untuk task yang ditutup manusia. Jangan pakai untuk pekerjaan yang belum jelas selesainya.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Judul task satu baris." },
        check: {
          type: "string",
          description: "Command shell yang harus exit 0 agar task lulus.",
        },
        manual: {
          type: "boolean",
          description: "True kalau task hanya bisa ditutup manusia. Jangan isi check sekaligus.",
        },
        cwd: {
          type: "string",
          description: "Direktori menjalankan check. Default direktori kerja agent.",
        },
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "memory_task_list",
    description: "Lihat task project ini beserta statusnya.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "memory_task_check",
    description:
      "Jalankan check untuk task yang belum selesai. Command berjalan dengan hak user; ini bisa mengubah file atau mengakses jaringan.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        ids: {
          type: "array",
          items: { type: "number" },
          description: "Id task tertentu. Kosong berarti semua task pending/failed.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "memory_task_report",
    description:
      "Ringkasan task selesai dan terbuka. Jangan klaim pekerjaan selesai kalau report masih menunjukkan task terbuka.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "memory_task_done",
    description:
      "Tutup task manual. Task yang punya check tidak bisa ditutup lewat tool ini; jalankan check atau minta manusia memakai CLI force.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "number", description: "Id task manual." },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
] as const;

function taskLine(task: Task, withOutput = false): string {
  const reason = task.forceReason ? ` · ${task.forceReason}` : "";
  const output =
    withOutput && task.output
      ? `\n  ${task.output.replace(/\r?\n/g, "\n  ").slice(-500)}`
      : "";
  return `#${task.id} ${task.status} · ${task.title}${reason}${output}`;
}

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function inside(root: string, target: string): boolean {
  const base = canonical(root);
  const path = canonical(target);
  const prefix = base.endsWith(sep) ? base : `${base}${sep}`;
  return path === base || path.startsWith(prefix);
}

export async function callTaskTool(
  name: string,
  args: any,
  db: Database,
  project: string,
  root?: string,
): Promise<string | null> {
  if (name === "memory_task_add") {
    const cwd = resolve(root ?? process.cwd(), String(args?.cwd ?? root ?? process.cwd()));
    if (root && !inside(root, cwd)) {
      throw new Error("cwd task harus berada di dalam project");
    }
    const id = addTask(db, {
      project,
      title: String(args?.title ?? ""),
      check: typeof args?.check === "string" ? args.check : undefined,
      manual: args?.manual === true,
      cwd,
    });
    return `Task #${id} ditambahkan.`;
  }

  if (name === "memory_task_list") {
    const tasks = listTasks(db, project);
    return tasks.length === 0 ? "Belum ada task." : tasks.map((task) => taskLine(task)).join("\n");
  }

  if (name === "memory_task_check") {
    let ids: number[] | undefined;
    if (args?.ids !== undefined) {
      if (!Array.isArray(args.ids)) throw new Error("ids harus berupa array angka");
      if (!args.ids.every((id: unknown) => typeof id === "number" && Number.isFinite(id))) {
        throw new Error("ids harus berupa angka");
      }
      ids = args.ids as number[];
    }
    if (root) {
      const selected = new Set(ids);
      for (const task of listTasks(db, project)) {
        if (!task.checkCmd) continue;
        if (selected.size > 0 && !selected.has(task.id)) continue;
        if (selected.size === 0 && task.status !== "pending" && task.status !== "failed") continue;
        if (!inside(root, task.cwd)) {
          throw new Error(`cwd task #${task.id} berada di luar project`);
        }
      }
    }
    const tasks = await checkTasks(db, project, ids && ids.length > 0 ? ids : undefined);
    if (tasks.length === 0) return "Tidak ada task yang perlu dicek.";
    return tasks.map((task) => taskLine(task, true)).join("\n");
  }

  if (name === "memory_task_report") {
    const report = reportTasks(db, project);
    const lines = [`Task ${project}: ${report.done}/${report.total} selesai, ${report.open} terbuka.`];
    if (report.tasks.length > 0) lines.push(...report.tasks.map((task) => taskLine(task)));
    return lines.join("\n");
  }

  if (name === "memory_task_done") {
    if (typeof args?.id !== "number" || !Number.isFinite(args.id)) {
      throw new Error("id task wajib diisi");
    }
    doneTask(db, args.id, project);
    return `Task #${args.id} selesai.`;
  }

  return null;
}
