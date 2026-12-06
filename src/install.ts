import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export const TARGETS = ["opencode", "claude", "codex", "gemini", "hermes"] as const;

export type InstallTarget = (typeof TARGETS)[number];

export type InstallStatus = "installed" | "skipped" | "manual";

export type InstallReport = {
  target: InstallTarget;
  status: InstallStatus;
  detail: string;
};

export type InstallOptions = {
  home?: string;
  targets?: InstallTarget[];
  dryRun?: boolean;
  packageRoot?: string;
  bunPath?: string;
};

type HookSpec = {
  event: string;
  matcher?: string;
  handler: Record<string, unknown>;
};

type HookInstall = {
  status: InstallStatus;
  detail: string;
  added?: boolean;
};

const BLOCK_BEGIN = "# beans-memory begin";
const BLOCK_END = "# beans-memory end";
const SANDBOX_ROOT_MARKER = "# beans-memory-writable-root: ";

function packageRootFromModule(): string {
  return join(import.meta.dir, "..");
}

function customDbPath(): string | undefined {
  return process.env.MEMORY_DB ? resolve(process.env.MEMORY_DB) : undefined;
}

function ensureDirectory(path: string, dryRun: boolean): void {
  if (dryRun || existsSync(path)) return;
  mkdirSync(path, { recursive: true });
}

function atomicWrite(path: string, content: string): void {
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o600;
  const temp = join(
    dirname(path),
    `.${basename(path)}.beans-memory-${process.pid}-${randomBytes(4).toString("hex")}.tmp`,
  );
  writeFileSync(temp, content, { mode });
  try {
    renameSync(temp, path);
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

function writeText(path: string, content: string, dryRun: boolean): boolean {
  if (existsSync(path) && readFileSync(path, "utf8") === content) return false;
  if (dryRun) return true;
  ensureDirectory(dirname(path), false);
  atomicWrite(path, content);
  return true;
}

function writeConfig(path: string, source: string | null, next: string, dryRun: boolean): boolean {
  if (source !== null && source === next) return false;
  if (dryRun) return true;
  if (source !== null && existsSync(path)) {
    const backupPath = `${path}.beans-memory.bak`;
    if (!existsSync(backupPath)) {
      copyFileSync(path, backupPath);
    }
  }
  ensureDirectory(dirname(path), false);
  atomicWrite(path, next);
  return true;
}

function skillSource(packageRoot: string): string {
  const path = join(packageRoot, "skills", "beans-memory", "SKILL.md");
  if (!existsSync(path)) throw new Error(`Skill tidak ditemukan: ${path}`);
  return readFileSync(path, "utf8");
}

function installSkill(home: string, packageRoot: string, dryRun: boolean): string {
  const path = join(home, ".claude", "skills", "beans-memory", "SKILL.md");
  writeText(path, skillSource(packageRoot), dryRun);
  return path;
}

function installHermesSkill(home: string, packageRoot: string, dryRun: boolean): string {
  const path = join(home, ".hermes", "skills", "beans-memory", "SKILL.md");
  writeText(path, skillSource(packageRoot), dryRun);
  return path;
}

function installCodexSkill(home: string, packageRoot: string, dryRun: boolean): string {
  const path = join(home, ".agents", "skills", "beans-memory", "SKILL.md");
  writeText(path, skillSource(packageRoot), dryRun);
  return path;
}

function loaderContent(entry: string, dbPath?: string): string {
  const dbLine = dbPath
    ? `const DB = ${JSON.stringify(dbPath)};
if (DB && !process.env.MEMORY_DB) process.env.MEMORY_DB = DB;
`
    : "";
  return `// Managed by beans-memory install. Re-run the command if the package moves.
import { pathToFileURL } from "node:url";

const ENTRY = ${JSON.stringify(entry)};
${dbLine}
const noop = {
  id: "memory",
  async setup() {
    return () => {};
  },
};

let plugin: unknown = noop;

try {
  const loaded = await import(pathToFileURL(ENTRY).href);
  if (loaded?.default?.setup) plugin = loaded.default;
} catch (error) {
  console.error("[memory] plugin not loaded:", error);
}

export default plugin;
`;
}

function findExistingLoader(
  pluginsDirectory: string,
): { path: string; managed: boolean } | null {
  if (!existsSync(pluginsDirectory)) return null;
  const candidates: string[] = [];
  for (const entry of readdirSync(pluginsDirectory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      candidates.push(join(pluginsDirectory, entry.name, "index.ts"));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      candidates.push(join(pluginsDirectory, entry.name));
    }
  }
  const pattern = /(beans|agent)-memory[\\/]+src[\\/]+plugin\.ts/;
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    const content = readFileSync(candidate, "utf8");
    if (pattern.test(content)) {
      return { path: candidate, managed: content.includes("Managed by beans-memory") };
    }
  }
  return null;
}

function mcpSnippet(bunPath: string, mcpPath: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        "beans-memory": {
          command: bunPath,
          args: [mcpPath],
        },
      },
    },
    null,
    2,
  );
}

function replaceBlock(source: string, block: string): string | null {
  const begin = source.indexOf(BLOCK_BEGIN);
  const end = source.indexOf(BLOCK_END);
  if (begin < 0 || end < begin) return null;
  return `${source.slice(0, begin)}${block}${source.slice(end + BLOCK_END.length)}`;
}

function managedBlockText(source: string): string | null {
  const begin = source.indexOf(BLOCK_BEGIN);
  const end = source.indexOf(BLOCK_END);
  if (begin < 0 || end < begin) return null;
  return source.slice(begin + BLOCK_BEGIN.length, end);
}

function recordedSandboxRoots(source: string): string[] {
  const body = managedBlockText(source);
  if (body === null) return [];
  const roots: string[] = [];
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith(SANDBOX_ROOT_MARKER)) continue;
    try {
      const value = JSON.parse(trimmed.slice(SANDBOX_ROOT_MARKER.length));
      if (typeof value === "string" && value.trim()) roots.push(value);
    } catch {
      // ignore a malformed marker
    }
  }
  return roots;
}

function tomlArrayValues(raw: string): string[] {
  const values: string[] = [];
  let index = 0;
  while (index < raw.length) {
    const char = raw[index];
    if (char === '"') {
      let cursor = index + 1;
      let value = "";
      while (cursor < raw.length) {
        const next = raw[cursor];
        if (next === "\\") {
          const escaped = raw[cursor + 1];
          if (escaped === undefined) break;
          value += next + escaped;
          cursor += 2;
          continue;
        }
        if (next === '"') break;
        value += next;
        cursor += 1;
      }
      try {
        values.push(JSON.parse(`"${value}"`));
      } catch {
        values.push(value);
      }
      index = cursor + 1;
      continue;
    }
    if (char === "'") {
      const end = raw.indexOf("'", index + 1);
      if (end < 0) {
        values.push(raw.slice(index + 1));
        break;
      }
      values.push(raw.slice(index + 1, end));
      index = end + 1;
      continue;
    }
    if (char === "#") {
      const newline = raw.indexOf("\n", index);
      index = newline < 0 ? raw.length : newline + 1;
      continue;
    }
    index += 1;
  }
  return values;
}

function appendBlock(source: string, block: string): string {
  const trimmed = source.trimEnd();
  return trimmed.length === 0 ? `${block}\n` : `${trimmed}\n\n${block}\n`;
}

function installOpencode(
  home: string,
  packageRoot: string,
  dbPath: string | undefined,
  dryRun: boolean,
): InstallReport {
  const pluginsDirectory = join(home, ".config", "opencode", "plugins");
  const existing = findExistingLoader(pluginsDirectory);
  const loaderPath = existing?.path ?? join(pluginsDirectory, "beans-memory", "index.ts");
  const skillPath = installSkill(home, packageRoot, dryRun);

  if (existing && !existing.managed) {
    return {
      target: "opencode",
      status: "manual",
      detail: `loader kustom terdeteksi dan tidak diubah: ${loaderPath}; skill: ${skillPath}`,
    };
  }

  const entry = join(packageRoot, "src", "plugin.ts");
  const changed = writeText(loaderPath, loaderContent(entry, dbPath), dryRun);
  return {
    target: "opencode",
    status: "installed",
    detail: `${changed ? "loader ditulis" : "loader sudah benar"}: ${loaderPath}; skill: ${skillPath}`,
  };
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function hookQuote(value: string): string {
  if (process.platform === "win32") {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return shellQuote(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function applyHookSpecs(
  settings: Record<string, unknown>,
  specs: HookSpec[],
  client: "claude" | "codex" | "gemini",
): { changed: boolean; error?: string } {
  let changed = false;
  let hooks = settings.hooks;
  if (hooks === undefined) {
    hooks = {};
    settings.hooks = hooks;
  }
  if (!isObject(hooks)) return { changed: false, error: "hooks bukan objek" };

  for (const spec of specs) {
    let groups = hooks[spec.event];
    if (groups === undefined) {
      groups = [];
      hooks[spec.event] = groups;
    }
    if (!Array.isArray(groups)) {
      return { changed: false, error: `hooks.${spec.event} bukan array` };
    }
    const command = String(spec.handler.command ?? "");
    const cliEvent = /--event (\S+)/.exec(command)?.[1] ?? spec.event;
    const marker = `hook --client ${client} --event ${cliEvent}`;
    const before = JSON.stringify(groups);
    const nextGroups: unknown[] = [];
    let placed = false;
    for (const group of groups) {
      if (!isObject(group) || !Array.isArray(group.hooks)) {
        nextGroups.push(group);
        continue;
      }
      const managedIndexes = group.hooks
        .map((handler, index) => (JSON.stringify(handler).includes(marker) ? index : -1))
        .filter((index) => index >= 0);
      if (managedIndexes.length === 0) {
        nextGroups.push(group);
        continue;
      }
      const kept = group.hooks.filter((_, index) => !managedIndexes.includes(index));
      if (!placed) {
        const nextHooks = [...kept];
        nextHooks.splice(Math.min(managedIndexes[0] ?? kept.length, nextHooks.length), 0, spec.handler);
        nextGroups.push({ ...group, hooks: nextHooks });
        placed = true;
      } else if (kept.length > 0) {
        nextGroups.push({ ...group, hooks: kept });
      }
    }
    if (!placed) {
      nextGroups.push(
        spec.matcher
          ? { matcher: spec.matcher, hooks: [spec.handler] }
          : { hooks: [spec.handler] },
      );
    }
    if (JSON.stringify(nextGroups) !== before) {
      hooks[spec.event] = nextGroups;
      changed = true;
    }
  }

  return { changed };
}

function removeHookMarkers(settings: Record<string, unknown>, markers: string[]): boolean {
  if (!isObject(settings.hooks)) return false;
  let changed = false;
  for (const [event, value] of Object.entries(settings.hooks)) {
    if (!Array.isArray(value)) continue;
    const nextGroups: unknown[] = [];
    for (const group of value) {
      if (!isObject(group) || !Array.isArray(group.hooks)) {
        nextGroups.push(group);
        continue;
      }
      const nextHooks = group.hooks.filter(
        (handler) => !markers.some((marker) => JSON.stringify(handler).includes(marker)),
      );
      if (nextHooks.length === group.hooks.length) {
        nextGroups.push(group);
        continue;
      }
      changed = true;
      if (nextHooks.length > 0) nextGroups.push({ ...group, hooks: nextHooks });
    }
    if (nextGroups.length === 0) delete settings.hooks[event];
    else settings.hooks[event] = nextGroups;
  }
  return changed;
}

function removeJsonHooks(path: string, markers: string[], dryRun: boolean): HookInstall {
  if (!existsSync(path)) return { status: "skipped", detail: `tidak ada: ${path}` };
  const source = readFileSync(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return { status: "manual", detail: `JSON tidak bisa dibaca: ${path}` };
  }
  if (!isObject(parsed)) return { status: "manual", detail: `format config tidak dikenali: ${path}` };
  if (!removeHookMarkers(parsed, markers)) return { status: "skipped", detail: `tidak ada hook: ${path}` };
  writeConfig(path, source, `${JSON.stringify(parsed, null, 2)}\n`, dryRun);
  return { status: "installed", detail: `hook dihapus: ${path}` };
}

function hookMarkers(client: "claude" | "codex" | "gemini"): string[] {
  return ["prompt", "tool", "session-start"].map(
    (event) => `hook --client ${client} --event ${event}`,
  );
}

function removeManagedBlock(path: string, dryRun: boolean): HookInstall {
  if (!existsSync(path)) return { status: "skipped", detail: `tidak ada: ${path}` };
  const source = readFileSync(path, "utf8");
  const block = replaceBlock(source, "");
  if (block === null) return { status: "skipped", detail: `tidak ada managed block: ${path}` };
  const next = block.replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  writeConfig(path, source, next, dryRun);
  return { status: "installed", detail: `managed block dihapus: ${path}` };
}

function hookSpecs(
  client: "claude" | "codex" | "gemini",
  packageRoot: string,
  bunPath: string,
  dbPath?: string,
): HookSpec[] {
  const cliPath = join(packageRoot, "src", "cli.ts");
  const timeout = client === "gemini" ? 10_000 : 10;
  const dbFlag = dbPath ? ` --db ${hookQuote(dbPath)}` : "";
  const command = (event: string): string =>
    `${hookQuote(bunPath)} ${hookQuote(cliPath)} hook --client ${client} --event ${event}${dbFlag}`;
  const handler = (event: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    type: "command",
    command: command(event),
    timeout,
    ...extra,
  });

  if (client === "claude") {
    return [
      { event: "SessionStart", handler: handler("session-start") },
      { event: "UserPromptSubmit", handler: handler("prompt") },
      {
        event: "PostToolUse",
        matcher: "Write|Edit|MultiEdit|NotebookEdit",
        handler: handler("tool"),
      },
    ];
  }

  if (client === "codex") {
    return [
      {
        event: "SessionStart",
        matcher: "startup|resume|clear|compact|fork",
        handler: handler("session-start", { additionalContextLimit: 2000 }),
      },
      { event: "UserPromptSubmit", handler: handler("prompt") },
      {
        event: "PostToolUse",
        matcher: "apply_patch|Write|Edit",
        handler: handler("tool"),
      },
    ];
  }

  return [
    { event: "SessionStart", handler: handler("session-start") },
    { event: "BeforeAgent", handler: handler("prompt") },
    {
      event: "AfterTool",
      matcher: "replace|write_file",
      handler: handler("tool"),
    },
  ];
}

function installJsonHooks(
  path: string,
  specs: HookSpec[],
  client: "claude" | "codex",
  dryRun: boolean,
): HookInstall {
  const exists = existsSync(path);
  let settings: Record<string, unknown> = {};
  let source: string | null = null;

  if (exists) {
    source = readFileSync(path, "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(source);
    } catch {
      return {
        status: "manual",
        detail: `JSON tidak bisa dibaca, hook tidak ditulis. Tambahkan manual: ${path}`,
      };
    }
    if (!isObject(parsed)) {
      return {
        status: "manual",
        detail: `Format config tidak dikenali, hook tidak ditulis. Tambahkan manual: ${path}`,
      };
    }
    settings = parsed;
  }

  const result = applyHookSpecs(settings, specs, client);
  if (result.error) {
    return {
      status: "manual",
      detail: `${result.error}; hook tidak ditulis. Tambahkan manual: ${path}`,
    };
  }
  if (!result.changed) {
    return { status: "skipped", detail: `hook sudah ada: ${path}` };
  }

  writeConfig(path, source, `${JSON.stringify(settings, null, 2)}\n`, dryRun);
  return { status: "installed", detail: `hook ditulis: ${path}` };
}

function installClaude(home: string, packageRoot: string, bunPath: string, dryRun: boolean): InstallReport {
  const skillPath = installSkill(home, packageRoot, dryRun);
  const mcpPath = join(packageRoot, "src", "mcp.ts");
  const hook = installJsonHooks(
    join(home, ".claude", "settings.json"),
    hookSpecs("claude", packageRoot, bunPath, customDbPath()),
    "claude",
    dryRun,
  );
  const dbPath = customDbPath();
  const envelope = dbPath ? ` -e MEMORY_DB=${shellQuote(dbPath)}` : "";
  const command = `claude mcp add --scope user --transport stdio${envelope} beans_memory -- ${shellQuote(bunPath)} ${shellQuote(mcpPath)}`;
  return {
    target: "claude",
    status: "manual",
    detail: `skill: ${skillPath}; hooks: ${hook.detail}; MCP manual: ${command}`,
  };
}

function installCodexSandbox(configPath: string, dbDir: string, dryRun: boolean): HookInstall {
  const exists = existsSync(configPath);
  const source = exists ? readFileSync(configPath, "utf8") : "";
  const header =
    /^\[[ \t]*(?:sandbox_workspace_write|"sandbox_workspace_write"|'sandbox_workspace_write')[ \t]*\][ \t]*(?:#.*)?$/m.exec(
      source,
    );
  const line = `writable_roots = [${JSON.stringify(dbDir)}]`;
  if (!header) {
    if (/sandbox_workspace_write/.test(source)) {
      return {
        status: "manual",
        detail: `Tabel sandbox_workspace_write ada dalam format yang tidak dikenali; tambahkan manual: ${dbDir}`,
      };
    }
    const block = `[sandbox_workspace_write]\n${line}\n`;
    writeConfig(configPath, exists ? source : null, appendBlock(source, block), dryRun);
    return { status: "installed", detail: `sandbox writable root ditulis: ${dbDir}`, added: true };
  }

  const start = (header.index ?? 0) + header[0].length;
  const rest = source.slice(start);
  const nextHeader = rest.search(/^\[/m);
  const section = nextHeader >= 0 ? rest.slice(0, nextHeader) : rest;
  const roots =
    /^[ \t]*(?:writable_roots|"writable_roots"|'writable_roots')[ \t]*=[ \t]*\[((?:[^\]"'\n]|"(?:[^"\\]|\\.)*"|'[^']*')*)\][ \t]*(?:#.*)?$/m.exec(
      section,
    );
  if (roots) {
    const values = tomlArrayValues(roots[1] ?? "");
    if (values.includes(dbDir)) {
      return { status: "skipped", detail: `sandbox sudah mengizinkan ${dbDir}`, added: false };
    }
    const nextLine = `writable_roots = [${[...values, dbDir].map((value) => JSON.stringify(value)).join(", ")}]`;
    const nextSection = section.replace(roots[0], nextLine);
    const next = `${source.slice(0, start)}${nextSection}${nextHeader >= 0 ? rest.slice(nextHeader) : ""}`;
    writeConfig(configPath, source, next, dryRun);
    return {
      status: "installed",
      detail: `sandbox writable root ditambahkan: ${dbDir}`,
      added: true,
    };
  }

  if (/^[ \t]*(?:writable_roots|"writable_roots"|'writable_roots')[ \t]*=/m.test(section)) {
    return {
      status: "manual",
      detail: `writable_roots multi-baris di ${configPath}; tambahkan manual: ${dbDir}`,
    };
  }

  const next = `${source.slice(0, start)}\n${line}${rest}`;
  writeConfig(configPath, source, next, dryRun);
  return { status: "installed", detail: `sandbox writable root ditulis: ${dbDir}`, added: true };
}

function installCodex(home: string, packageRoot: string, bunPath: string, dryRun: boolean): InstallReport {
  const configPath = join(home, ".codex", "config.toml");
  const mcpPath = join(packageRoot, "src", "mcp.ts");
  const skillPath = installCodexSkill(home, packageRoot, dryRun);
  const dbPath = customDbPath();
  const dbDir = dbPath
    ? dirname(dbPath)
    : join(home, ".local", "share", "beans-memory");
  if (!dryRun) ensureDirectory(dbDir, false);
  const sourceBefore = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
  const previousRecorded = recordedSandboxRoots(sourceBefore);
  const staleRoots = previousRecorded.filter((root) => root !== dbDir);
  for (const root of staleRoots) removeCodexSandbox(configPath, root, dryRun);
  const sandbox = installCodexSandbox(configPath, dbDir, dryRun);
  const recorded = previousRecorded.filter((root) => root === dbDir);
  if (sandbox.added && !recorded.includes(dbDir)) recorded.push(dbDir);
  const hook = installJsonHooks(
    join(home, ".codex", "hooks.json"),
    hookSpecs("codex", packageRoot, bunPath, dbPath),
    "codex",
    dryRun,
  );
  const hooks = `; skill: ${skillPath}; sandbox: ${sandbox.detail}; hooks: ${hook.detail}`;
  const block = [
    BLOCK_BEGIN,
    ...recorded.map((root) => `${SANDBOX_ROOT_MARKER}${JSON.stringify(root)}`),
    "[mcp_servers.beans_memory]",
    `command = ${JSON.stringify(bunPath)}`,
    `args = [${JSON.stringify(mcpPath)}]`,
    ...(dbPath ? [`env = { MEMORY_DB = ${JSON.stringify(dbPath)} }`] : []),
    "startup_timeout_sec = 20",
    "tool_timeout_sec = 60",
    BLOCK_END,
  ].join("\n");

  if (!existsSync(configPath)) {
    writeText(configPath, `${block}\n`, dryRun);
    return {
      target: "codex",
      status: "installed",
      detail: `config ditulis: ${configPath}${hooks}`,
    };
  }

  const source = readFileSync(configPath, "utf8");
  const replaced = replaceBlock(source, block);
  if (replaced !== null) {
    writeConfig(configPath, source, replaced, dryRun);
    return {
      target: "codex",
      status: "installed",
      detail: `config diperbarui: ${configPath}${hooks}`,
    };
  }
  if (/^[ \t]*\[mcp_servers\s*\.\s*["']?beans_memory["']?(?:\s*\.|\s*\])/m.test(source)) {
    if (sandbox.added) removeCodexSandbox(configPath, dbDir, dryRun);
    return {
      target: "codex",
      status: "skipped",
      detail: `mcp_servers.beans_memory sudah ada di ${configPath}; tidak diubah${hooks}`,
    };
  }
  writeConfig(configPath, source, appendBlock(source, block), dryRun);
  return {
    target: "codex",
    status: "installed",
    detail: `config ditambahkan: ${configPath}${hooks}`,
  };
}

function installGemini(home: string, packageRoot: string, bunPath: string, dryRun: boolean): InstallReport {
  const configPath = join(home, ".gemini", "settings.json");
  const mcpPath = join(packageRoot, "src", "mcp.ts");
  const dbPath = customDbPath();
  const specs = hookSpecs("gemini", packageRoot, bunPath, dbPath);
  const server = {
    command: bunPath,
    args: [mcpPath],
    timeout: 30000,
    trust: false,
    ...(dbPath ? { env: { MEMORY_DB: dbPath } } : {}),
  };
  const snippet = mcpSnippet(bunPath, mcpPath);

  if (!existsSync(configPath)) {
    const settings: Record<string, unknown> = {};
    const hooks = applyHookSpecs(settings, specs, "gemini");
    if (hooks.error) {
      return { target: "gemini", status: "manual", detail: hooks.error };
    }
    settings.mcpServers = { "beans-memory": server };
    writeConfig(configPath, null, `${JSON.stringify(settings, null, 2)}\n`, dryRun);
    return {
      target: "gemini",
      status: "installed",
      detail: `config ditulis: ${configPath}; hooks ditulis`,
    };
  }

  const source = readFileSync(configPath, "utf8");
  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(source);
  } catch {
    return {
      target: "gemini",
      status: "manual",
      detail: `JSON tidak bisa dibaca, tidak diubah. Tambahkan manual:\n${snippet}`,
    };
  }

  if (parsedRaw === null || typeof parsedRaw !== "object" || Array.isArray(parsedRaw)) {
    return {
      target: "gemini",
      status: "manual",
      detail: `Format settings tidak dikenali, tidak diubah. Tambahkan manual:\n${snippet}`,
    };
  }

  const parsed = parsedRaw as Record<string, unknown>;
  const hooks = applyHookSpecs(parsed, specs, "gemini");
  if (hooks.error) {
    return {
      target: "gemini",
      status: "manual",
      detail: `${hooks.error}; hook tidak ditulis. Tambahkan manual:\n${snippet}`,
    };
  }

  const existingServers = parsed.mcpServers;
  if (
    existingServers !== undefined &&
    (existingServers === null || typeof existingServers !== "object" || Array.isArray(existingServers))
  ) {
    return {
      target: "gemini",
      status: "manual",
      detail: `mcpServers bukan objek, tidak diubah. Tambahkan manual:\n${snippet}`,
    };
  }

  const servers = existingServers ? (existingServers as Record<string, unknown>) : {};
  const hadServer = Object.hasOwn(servers, "beans-memory");
  let mcpChanged = false;
  if (!hadServer) {
    servers["beans-memory"] = server;
    mcpChanged = true;
  } else {
    const existingServer = servers["beans-memory"];
    const managed =
      isObject(existingServer) &&
      existingServer.command === bunPath &&
      Array.isArray(existingServer.args) &&
      existingServer.args[0] === mcpPath;
    if (managed) {
      const env = isObject(existingServer.env) ? { ...existingServer.env } : {};
      const before = JSON.stringify(existingServer);
      if (dbPath) env.MEMORY_DB = dbPath;
      else delete env.MEMORY_DB;
      const next: Record<string, unknown> = { ...existingServer };
      if (Object.keys(env).length > 0) next.env = env;
      else delete next.env;
      if (JSON.stringify(next) !== before) {
        servers["beans-memory"] = next;
        mcpChanged = true;
      }
    }
  }
  parsed.mcpServers = servers;

  if (!hooks.changed && !mcpChanged) {
    return {
      target: "gemini",
      status: "skipped",
      detail: `mcpServers.beans-memory dan hook sudah ada di ${configPath}`,
    };
  }

  writeConfig(configPath, source, `${JSON.stringify(parsed, null, 2)}\n`, dryRun);
  return {
    target: "gemini",
    status: "installed",
    detail: `config diperbarui: ${configPath}; mcp ${
      mcpChanged ? "diperbarui" : "sudah ada"
    }; hook ${hooks.changed ? "ditulis" : "sudah ada"}`,
  };
}

function installHermes(home: string, packageRoot: string, bunPath: string, dryRun: boolean): InstallReport {
  const skillPath = installHermesSkill(home, packageRoot, dryRun);
  const configPath = join(home, ".hermes", "config.yaml");
  const mcpPath = join(packageRoot, "src", "mcp.ts");
  const block = [
    BLOCK_BEGIN,
    "mcp_servers:",
    "  beans-memory:",
    `    command: ${JSON.stringify(bunPath)}`,
    "    args:",
    `      - ${JSON.stringify(mcpPath)}`,
    BLOCK_END,
  ].join("\n");

  if (!existsSync(configPath)) {
    writeText(configPath, `${block}\n`, dryRun);
    return {
      target: "hermes",
      status: "installed",
      detail: `skill: ${skillPath}; config ditulis: ${configPath}`,
    };
  }

  const source = readFileSync(configPath, "utf8");
  const replaced = replaceBlock(source, block);
  if (replaced !== null) {
    writeConfig(configPath, source, replaced, dryRun);
    return {
      target: "hermes",
      status: "installed",
      detail: `skill: ${skillPath}; config diperbarui: ${configPath}`,
    };
  }
  if (/^[ \t]*["']?mcp_servers["']?\s*:/m.test(source)) {
    return {
      target: "hermes",
      status: "manual",
      detail: `skill: ${skillPath}; mcp_servers sudah ada di ${configPath}. Tambahkan manual:\n${block}`,
    };
  }

  writeConfig(configPath, source, appendBlock(source, block), dryRun);
  return {
    target: "hermes",
    status: "installed",
    detail: `skill: ${skillPath}; config ditambahkan: ${configPath}`,
  };
}

function uninstallOpencode(home: string, dryRun: boolean): InstallReport {
  const directory = join(home, ".config", "opencode", "plugins");
  const existing = findExistingLoader(directory);
  if (!existing) return { target: "opencode", status: "skipped", detail: "loader tidak ada" };
  if (!existing.managed) {
    return {
      target: "opencode",
      status: "manual",
      detail: `loader kustom tidak dihapus: ${existing.path}`,
    };
  }
  if (!dryRun) rmSync(existing.path, { force: true });
  if (!dryRun) {
    try {
      rmSync(dirname(existing.path), { recursive: false });
    } catch {
      // directory may contain other files
    }
  }
  return { target: "opencode", status: "installed", detail: `loader dihapus: ${existing.path}` };
}

function uninstallClaude(home: string, dryRun: boolean): InstallReport {
  const hooks = removeJsonHooks(
    join(home, ".claude", "settings.json"),
    hookMarkers("claude"),
    dryRun,
  );
  return {
    target: "claude",
    status: hooks.status,
    detail: `${hooks.detail}; MCP manual: claude mcp remove beans_memory`,
  };
}

function removeCodexSandbox(configPath: string, dbDir: string, dryRun: boolean): HookInstall {
  if (!existsSync(configPath)) return { status: "skipped", detail: `tidak ada: ${configPath}` };
  const source = readFileSync(configPath, "utf8");
  const header =
    /^\[[ \t]*(?:sandbox_workspace_write|"sandbox_workspace_write"|'sandbox_workspace_write')[ \t]*\][ \t]*(?:#.*)?$/m.exec(
      source,
    );
  if (!header) return { status: "skipped", detail: `tidak ada sandbox table: ${configPath}` };
  const start = (header.index ?? 0) + header[0].length;
  const rest = source.slice(start);
  const nextHeader = rest.search(/^\[/m);
  const section = nextHeader >= 0 ? rest.slice(0, nextHeader) : rest;
  const roots =
    /^[ \t]*(?:writable_roots|"writable_roots"|'writable_roots')[ \t]*=[ \t]*\[((?:[^\]"'\n]|"(?:[^"\\]|\\.)*"|'[^']*')*)\][ \t]*(?:#.*)?$/m.exec(
      section,
    );
  if (!roots) {
    if (/^[ \t]*(?:writable_roots|"writable_roots"|'writable_roots')[ \t]*=/m.test(section)) {
      return {
        status: "manual",
        detail: `writable_roots tidak bisa dibaca otomatis di ${configPath}; hapus manual: ${dbDir}`,
      };
    }
    return { status: "skipped", detail: `tidak ada writable_roots: ${configPath}` };
  }
  const values = tomlArrayValues(roots[1] ?? "");
  const kept = values.filter((value) => value !== dbDir);
  if (kept.length === values.length) {
    return { status: "skipped", detail: `sandbox tidak memuat ${dbDir}` };
  }
  const nextLine = `writable_roots = [${kept.map((value) => JSON.stringify(value)).join(", ")}]`;
  const nextSection = section.replace(roots[0], nextLine);
  const next = `${source.slice(0, start)}${nextSection}${nextHeader >= 0 ? rest.slice(nextHeader) : ""}`;
  writeConfig(configPath, source, next, dryRun);
  return { status: "installed", detail: `sandbox writable root dihapus: ${dbDir}` };
}

function uninstallCodex(home: string, dryRun: boolean): InstallReport {
  const configPath = join(home, ".codex", "config.toml");
  const source = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
  const recorded = recordedSandboxRoots(source);

  const hooks = removeJsonHooks(
    join(home, ".codex", "hooks.json"),
    hookMarkers("codex"),
    dryRun,
  );
  const sandboxResults = recorded.map((root) => removeCodexSandbox(configPath, root, dryRun));
  const sandboxManual = sandboxResults.some((result) => result.status === "manual");
  const config = sandboxManual
    ? {
        status: "manual" as const,
        detail: `managed block dipertahankan karena writable root belum bisa dihapus: ${configPath}`,
      }
    : removeManagedBlock(configPath, dryRun);
  const sandboxDetails =
    sandboxResults.length > 0
      ? sandboxResults.map((result) => result.detail)
      : ["tidak ada writable root tercatat; periksa sandbox_workspace_write manual"];
  const manual =
    hooks.status === "manual" ||
    config.status === "manual" ||
    sandboxManual;
  return {
    target: "codex",
    status: manual ? "manual" : "installed",
    detail: `${hooks.detail}; ${config.detail}; ${sandboxDetails.join("; ")}`,
  };
}

function uninstallGemini(
  home: string,
  packageRoot: string,
  bunPath: string,
  dryRun: boolean,
): InstallReport {
  const path = join(home, ".gemini", "settings.json");
  if (!existsSync(path)) return { target: "gemini", status: "skipped", detail: `tidak ada: ${path}` };
  const source = readFileSync(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return { target: "gemini", status: "manual", detail: `JSON tidak bisa dibaca: ${path}` };
  }
  if (!isObject(parsed)) {
    return { target: "gemini", status: "manual", detail: `format config tidak dikenali: ${path}` };
  }
  let changed = removeHookMarkers(parsed, hookMarkers("gemini"));
  const servers = isObject(parsed.mcpServers) ? parsed.mcpServers : undefined;
  const server = servers?.["beans-memory"];
  const mcpPath = join(packageRoot, "src", "mcp.ts");
  if (
    servers &&
    isObject(server) &&
    server.command === bunPath &&
    Array.isArray(server.args) &&
    server.args[0] === mcpPath
  ) {
    delete servers["beans-memory"];
    changed = true;
  }
  if (!changed) return { target: "gemini", status: "skipped", detail: "tidak ada config beans-memory" };
  writeConfig(path, source, `${JSON.stringify(parsed, null, 2)}\n`, dryRun);
  return { target: "gemini", status: "installed", detail: `config dihapus: ${path}` };
}

function uninstallHermes(home: string, dryRun: boolean): InstallReport {
  const config = removeManagedBlock(join(home, ".hermes", "config.yaml"), dryRun);
  return {
    target: "hermes",
    status: config.status,
    detail: config.detail,
  };
}

function detectTargets(home: string): InstallTarget[] {
  const detected: InstallTarget[] = [];
  if (existsSync(join(home, ".config", "opencode"))) detected.push("opencode");
  if (existsSync(join(home, ".claude"))) detected.push("claude");
  if (existsSync(join(home, ".codex"))) detected.push("codex");
  if (existsSync(join(home, ".gemini"))) detected.push("gemini");
  if (existsSync(join(home, ".hermes"))) detected.push("hermes");
  return detected;
}

export function install(options: InstallOptions = {}): InstallReport[] {
  const home = options.home ?? homedir();
  const packageRoot = options.packageRoot ?? packageRootFromModule();
  const bunPath = options.bunPath ?? process.execPath;
  const dryRun = options.dryRun ?? false;
  const visibleTargets = options.targets ?? detectTargets(home);

  if (visibleTargets.length === 0) {
    throw new Error(
      "Tidak ada agent yang terdeteksi. Pilih target: --opencode, --claude, --codex, --gemini, --hermes, atau --all.",
    );
  }

  const reports: InstallReport[] = [];
  for (const target of visibleTargets) {
    if (target === "opencode")
      reports.push(installOpencode(home, packageRoot, customDbPath(), dryRun));
    if (target === "claude") reports.push(installClaude(home, packageRoot, bunPath, dryRun));
    if (target === "codex") reports.push(installCodex(home, packageRoot, bunPath, dryRun));
    if (target === "gemini") reports.push(installGemini(home, packageRoot, bunPath, dryRun));
    if (target === "hermes") reports.push(installHermes(home, packageRoot, bunPath, dryRun));
  }
  return dryRun
    ? reports.map((report) => ({ ...report, detail: `[dry-run] ${report.detail}` }))
    : reports;
}

export function uninstall(options: InstallOptions = {}): InstallReport[] {
  const home = options.home ?? homedir();
  const packageRoot = options.packageRoot ?? packageRootFromModule();
  const bunPath = options.bunPath ?? process.execPath;
  const dryRun = options.dryRun ?? false;
  const visibleTargets = options.targets ?? detectTargets(home);
  if (visibleTargets.length === 0) {
    throw new Error(
      "Tidak ada agent yang terdeteksi. Pilih target: --opencode, --claude, --codex, --gemini, --hermes, atau --all.",
    );
  }

  const reports: InstallReport[] = [];
  for (const target of visibleTargets) {
    if (target === "opencode") reports.push(uninstallOpencode(home, dryRun));
    if (target === "claude") reports.push(uninstallClaude(home, dryRun));
    if (target === "codex") reports.push(uninstallCodex(home, dryRun));
    if (target === "gemini") reports.push(uninstallGemini(home, packageRoot, bunPath, dryRun));
    if (target === "hermes") reports.push(uninstallHermes(home, dryRun));
  }
  return dryRun
    ? reports.map((report) => ({ ...report, detail: `[dry-run] ${report.detail}` }))
    : reports;
}
