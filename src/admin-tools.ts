import type { Database } from "bun:sqlite";
import { createBackup } from "./backup";
import { listProjects } from "./projects";

export const ADMIN_TOOL_DEFS = [
  {
    name: "memory_projects",
    description:
      "Lihat project yang tersimpan di memory beserta jumlah catatan, prompt, sesi, dan task. Read-only; tidak membuka isi catatan.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "memory_backup",
    description:
      "Buat snapshot SQLite dari database memory di folder backup privat. Tidak menerima path dan tidak menimpa file lama.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
] as const;

export function callAdminTool(
  name: string,
  _args: any,
  db: Database,
  dbPath: string,
): string | null {
  if (name === "memory_projects") {
    const projects = listProjects(db);
    if (projects.length === 0) return "Belum ada project.";
    return [
      `Project: ${projects.length}`,
      ...projects.map(
        (item) =>
          `${item.project}${item.legacy ? " (legacy)" : ""} · ${item.observations} catatan · ${
            item.prompts
          } prompt · ${item.sessions} sesi · ${item.tasks} task${
            item.lastObservation ? ` · terakhir ${item.lastObservation.slice(0, 10)}` : ""
          }`,
      ),
    ].join("\n");
  }

  if (name === "memory_backup") {
    const result = createBackup(db, dbPath, "auto");
    return `Backup: ${result.path} (${result.size} bytes)`;
  }

  return null;
}
