import type { Database } from "bun:sqlite";
import { resolve } from "node:path";
import { formatContext } from "./context";
import { resolveProject } from "./project";
import { addPrompt, ensureSession, recentObservations, touchSessionFiles } from "./repo";

export type HookClient = "claude" | "codex" | "gemini";
export type HookEvent = "prompt" | "tool" | "session-start";

export type HookResult = {
  output?: Record<string, unknown>;
};

const EDIT_TOOLS = new Set([
  "Write",
  "write",
  "write_file",
  "Edit",
  "edit",
  "MultiEdit",
  "multiedit",
  "NotebookEdit",
  "replace",
  "apply_patch",
  "patch",
]);

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function collectFiles(payload: Record<string, unknown>): string[] {
  const toolName = String(payload.tool_name ?? payload.toolName ?? "");
  if (!EDIT_TOOLS.has(toolName) && !/edit|write|patch|replace/i.test(toolName)) return [];

  const input =
    payload.tool_input && typeof payload.tool_input === "object"
      ? (payload.tool_input as Record<string, unknown>)
      : payload.toolInput && typeof payload.toolInput === "object"
        ? (payload.toolInput as Record<string, unknown>)
        : {};

  const files: string[] = [];
  const add = (value: unknown): void => {
    const path = text(value);
    if (path) files.push(path);
  };

  add(input.file_path);
  add(input.filePath);
  add(input.path);
  add(input.filename);
  add(input.notebook_path);

  if (Array.isArray(input.edits)) {
    for (const edit of input.edits) {
      if (!edit || typeof edit !== "object") continue;
      const record = edit as Record<string, unknown>;
      add(record.file_path);
      add(record.filePath);
      add(record.path);
    }
  }

  const command = text(input.command);
  if (command) {
    for (const match of command.matchAll(/^\*\*\* (?:Add File|Update File|Delete File): (.+)$/gm)) {
      add(match[1]);
    }
  }

  return [...new Set(files)];
}

export function handleHook(
  db: Database,
  options: {
    client: HookClient;
    event: HookEvent;
    payload: Record<string, unknown>;
    project?: string;
  },
): HookResult {
  const sessionID = text(options.payload.session_id) || text(options.payload.sessionId);
  if (!sessionID) return {};

  const directory = resolve(text(options.payload.cwd) || process.cwd());
  const project = options.project || resolveProject(directory);
  ensureSession(db, { id: sessionID, project, directory });

  if (options.event === "prompt") {
    const prompt = text(options.payload.prompt) || text(options.payload.user_prompt);
    if (prompt) addPrompt(db, { sessionID, project, body: prompt });
    return {};
  }

  if (options.event === "tool") {
    const files = collectFiles(options.payload);
    if (files.length > 0) touchSessionFiles(db, sessionID, files);
    return {};
  }

  if (options.event === "session-start") {
    const context = formatContext(project, recentObservations(db, project, 8));
    if (!context) return {};
    return {
      output: {
        hookSpecificOutput: {
          hookEventName: "SessionStart",
          additionalContext: context,
        },
      },
    };
  }

  return {};
}
