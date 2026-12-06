import { createHash } from "node:crypto";

export function observationHash(project: string, title: string, body: string): string {
  return createHash("sha256")
    .update(JSON.stringify([project, title.trim().slice(0, 300), (body ?? "").trim().slice(0, 20000)]))
    .digest("hex");
}
