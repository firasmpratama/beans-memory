import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function hookErrorLogPath(dbPath: string): string {
  return join(dirname(dbPath), "hook-errors.log");
}

export function recordHookError(dbPath: string, message: string): void {
  try {
    const path = hookErrorLogPath(dbPath);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    appendFileSync(path, `${new Date().toISOString()} ${message}\n`, { mode: 0o600 });
    try {
      chmodSync(path, 0o600);
    } catch {
      // best effort
    }
  } catch {
    // diagnostics must never block the host
  }
}

export function readHookErrors(dbPath: string, limit = 5): string[] {
  const path = hookErrorLogPath(dbPath);
  if (!existsSync(path)) return [];
  try {
    return readFileSync(path, "utf8").trimEnd().split("\n").slice(-limit);
  } catch {
    return [];
  }
}
