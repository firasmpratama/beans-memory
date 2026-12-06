import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

type RpcResponse = {
  id: number;
  jsonrpc: string;
  result?: {
    protocolVersion?: string;
    serverInfo?: { name: string; version: string };
    tools?: Array<{ name: string; annotations?: Record<string, boolean> }>;
    content?: Array<{ type: string; text: string }>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
};

describe("MCP stdio server", () => {
  test("initializes, lists tools, stores and searches a note, then shuts down", async () => {
    const directory = mkdtempSync(join(tmpdir(), "beans-memory-mcp-e2e-"));
    const databasePath = join(directory, "memory.db");
    const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
    const child = spawn(process.execPath, ["src/mcp.ts"], {
      cwd: projectRoot,
      env: {
        ...process.env,
        MEMORY_DB: databasePath,
        MEMORY_PROJECT: "mcp-e2e",
      },
      stdio: "pipe",
    });
    const exitPromise = once(child, "exit");
    const lines = createInterface({ input: child.stdout });
    const queuedLines: string[] = [];
    const waitingReaders: Array<(line: string) => void> = [];
    let stderr = "";

    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    lines.on("line", (line) => {
      const reader = waitingReaders.shift();
      if (reader) {
        reader(line);
      } else {
        queuedLines.push(line);
      }
    });

    const nextLine = (): Promise<string> =>
      new Promise((resolve, reject) => {
        const queuedLine = queuedLines.shift();
        if (queuedLine !== undefined) {
          resolve(queuedLine);
          return;
        }

        const reader = (line: string): void => {
          clearTimeout(timeout);
          resolve(line);
        };
        const timeout = setTimeout(() => {
          const readerIndex = waitingReaders.indexOf(reader);
          if (readerIndex >= 0) {
            waitingReaders.splice(readerIndex, 1);
          }
          reject(new Error("Timed out waiting for MCP response"));
        }, 5000);
        waitingReaders.push(reader);
      });

    const request = async (
      id: number,
      method: string,
      params?: Record<string, unknown>,
    ): Promise<RpcResponse> => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return JSON.parse(await nextLine()) as RpcResponse;
    };

    let exit: unknown[];
    try {
      child.stdin.write("not-json\n");
      const malformed = JSON.parse(await nextLine()) as RpcResponse;
      expect(malformed.error).toEqual({ code: -32700, message: "Parse error" });

      const initialized = await request(1, "initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
      });
      expect(initialized.jsonrpc).toBe("2.0");
      expect(initialized.id).toBe(1);
      expect(initialized.result?.protocolVersion).toBe("2024-11-05");
      expect(initialized.result?.serverInfo?.name).toBe("beans-memory");

      const unknownMethod = await request(20, "method/not-found");
      expect(unknownMethod.error).toEqual({
        code: -32601,
        message: "Method not found: method/not-found",
      });

      const tools = await request(2, "tools/list");
      const toolNames = tools.result?.tools?.map((tool) => tool.name);
      expect(toolNames).toContain("memory_note");
      expect(toolNames).toContain("memory_search");
      expect(toolNames).toContain("memory_task_add");
      expect(toolNames).toContain("memory_task_list");
      expect(toolNames).toContain("memory_task_check");
      expect(toolNames).toContain("memory_task_report");
      expect(toolNames).toContain("memory_task_done");
      expect(toolNames).toContain("memory_projects");
      expect(toolNames).toContain("memory_backup");
      expect(toolNames).not.toContain("memory_import");

      const readOnly = {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      };
      for (const name of ["memory_search", "memory_get", "memory_stats"]) {
        expect(tools.result?.tools?.find((tool) => tool.name === name)?.annotations).toEqual(
          readOnly,
        );
      }
      expect(tools.result?.tools?.find((tool) => tool.name === "memory_note")?.annotations).toEqual({
        ...readOnly,
        readOnlyHint: false,
      });
      expect(
        tools.result?.tools?.find((tool) => tool.name === "memory_task_check")?.annotations,
      ).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
      });
      expect(
        tools.result?.tools?.find((tool) => tool.name === "memory_task_list")?.annotations,
      ).toEqual(readOnly);

      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
      );

      const unknownTool = await request(21, "tools/call", {
        name: "tool/not-found",
        arguments: {},
      });
      expect(unknownTool.result?.isError).toBe(true);
      expect(unknownTool.result?.content?.[0]?.text).toContain("Tool tidak dikenal");

      const note = await request(3, "tools/call", {
        name: "memory_note",
        arguments: {
          title: "MCP durable note",
          body: "violet constellation archive",
          type: "decision",
        },
      });
      expect(note.result?.content?.[0]?.text).toMatch(/^Catatan tersimpan sebagai #\d+\.$/);
      const noteId = Number(note.result?.content?.[0]?.text?.match(/#(\d+)/)?.[1]);
      expect(Number.isInteger(noteId)).toBe(true);

      const fetched = await request(5, "tools/call", {
        name: "memory_get",
        arguments: { ids: [noteId] },
      });
      expect(fetched.result?.content?.[0]?.text).toContain("MCP durable note");
      expect(fetched.result?.content?.[0]?.text).toContain("violet constellation archive");

      const stats = await request(6, "tools/call", {
        name: "memory_stats",
        arguments: {},
      });
      expect(stats.result?.content?.[0]?.text).toContain("1 catatan");
      expect(stats.result?.content?.[0]?.text).toContain("mcp-e2e");

      const search = await request(4, "tools/call", {
        name: "memory_search",
        arguments: { query: "constellation" },
      });
      expect(search.result?.content?.[0]?.text).toContain("MCP durable note");
      expect(search.result?.content?.[0]?.text).toContain("constellation");

      const addedTask = await request(7, "tools/call", {
        name: "memory_task_add",
        arguments: {
          title: "MCP task",
          check: 'bun -e "process.exit(0)"',
          cwd: projectRoot,
        },
      });
      const taskText = addedTask.result?.content?.[0]?.text ?? "";
      expect(taskText).toMatch(/^Task #\d+ ditambahkan\.$/);
      const taskId = Number(taskText.match(/#(\d+)/)?.[1]);
      expect(Number.isInteger(taskId)).toBe(true);

      const invalidCheck = await request(11, "tools/call", {
        name: "memory_task_check",
        arguments: { ids: ["not-a-number"] },
      });
      expect(invalidCheck.result?.isError).toBe(true);
      expect(invalidCheck.result?.content?.[0]?.text).toContain("angka");

      const invalidType = await request(12, "tools/call", {
        name: "memory_task_check",
        arguments: { ids: [true] },
      });
      expect(invalidType.result?.isError).toBe(true);
      expect(invalidType.result?.content?.[0]?.text).toContain("angka");

      const listedTask = await request(8, "tools/call", {
        name: "memory_task_list",
        arguments: {},
      });
      expect(listedTask.result?.content?.[0]?.text).toContain("MCP task");

      const checkedTask = await request(9, "tools/call", {
        name: "memory_task_check",
        arguments: { ids: [taskId] },
      });
      expect(checkedTask.result?.content?.[0]?.text).toContain("passed");

      const taskReport = await request(10, "tools/call", {
        name: "memory_task_report",
        arguments: {},
      });
      expect(taskReport.result?.content?.[0]?.text).toContain("selesai");

      const projects = await request(12, "tools/call", {
        name: "memory_projects",
        arguments: {},
      });
      expect(projects.result?.content?.[0]?.text).toContain("mcp-e2e");

      const backup = await request(13, "tools/call", {
        name: "memory_backup",
        arguments: {},
      });
      expect(backup.result?.content?.[0]?.text).toContain("Backup:");
    } finally {
      child.stdin.end();
      const killTimeout = setTimeout(() => child.kill(), 5000);
      exit = (await exitPromise) as unknown[];
      clearTimeout(killTimeout);
      lines.close();
      rmSync(directory, { recursive: true, force: true });
    }

    expect(exit[0]).toBe(0);
    expect(exit[1]).toBeNull();
    expect(stderr).toBe("");
  });
});
