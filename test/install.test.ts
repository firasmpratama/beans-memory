import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { install, uninstall } from "../src/install";

const directory = mkdtempSync(join(tmpdir(), "beans-memory-install-"));
const packageRoot = join(import.meta.dir, "..");
const bunPath = "/usr/local/bin/bun";

function makeHome(name: string): string {
  const home = join(directory, name);
  mkdirSync(home, { recursive: true });
  return home;
}

function snapshot(paths: string[]): Record<string, string> {
  const files: Record<string, string> = {};
  for (const path of paths) files[path] = readFileSync(path, "utf8");
  return files;
}

afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe("install", () => {
  test("writes an idempotent OpenCode loader and the shared skill", () => {
    const home = makeHome("opencode");

    install({ home, targets: ["opencode"], packageRoot, bunPath });
    const loader = join(home, ".config", "opencode", "plugins", "beans-memory", "index.ts");
    const first = readFileSync(loader, "utf8");

    expect(first).toContain(JSON.stringify(join(packageRoot, "src", "plugin.ts")));
    expect(first).toContain("async setup()");
    expect(first).toContain("noop");
    expect(existsSync(join(home, ".claude", "skills", "beans-memory", "SKILL.md"))).toBe(true);

    install({ home, targets: ["opencode"], packageRoot, bunPath });

    expect(readFileSync(loader, "utf8")).toBe(first);
    expect(readdirSync(join(home, ".config", "opencode", "plugins"))).toEqual(["beans-memory"]);
  });

  test("embeds a custom MEMORY_DB fallback in the OpenCode loader", () => {
    const home = makeHome("opencode-custom-db");
    const custom = join(home, "custom-data", "memory.db");
    const previous = process.env.MEMORY_DB;
    process.env.MEMORY_DB = custom;
    try {
      install({ home, targets: ["opencode"], packageRoot, bunPath });
    } finally {
      if (previous === undefined) delete process.env.MEMORY_DB;
      else process.env.MEMORY_DB = previous;
    }

    const loader = join(home, ".config", "opencode", "plugins", "beans-memory", "index.ts");
    const first = readFileSync(loader, "utf8");
    expect(first).toContain(JSON.stringify(custom));
    expect(first).toContain("!process.env.MEMORY_DB");

    try {
      delete process.env.MEMORY_DB;
      install({ home, targets: ["opencode"], packageRoot, bunPath });
    } finally {
      if (previous !== undefined) process.env.MEMORY_DB = previous;
    }
    const reset = readFileSync(loader, "utf8");
    expect(reset).not.toContain(JSON.stringify(custom));
    expect(reset).not.toContain("const DB =");
  });

  test("resolves the package root from the module when not provided", () => {
    const home = makeHome("default-root");
    mkdirSync(join(home, ".config", "opencode", "plugins"), { recursive: true });

    install({ home, targets: ["opencode"], bunPath });

    const loader = join(home, ".config", "opencode", "plugins", "beans-memory", "index.ts");
    expect(readFileSync(loader, "utf8")).toContain(
      JSON.stringify(join(packageRoot, "src", "plugin.ts")),
    );
  });

  test("updates a managed loader written with Windows path separators", () => {
    const home = makeHome("opencode-windows");
    const pluginsDirectory = join(home, ".config", "opencode", "plugins");
    mkdirSync(pluginsDirectory, { recursive: true });
    const loader = join(pluginsDirectory, "custom.ts");
    writeFileSync(
      loader,
      `${String.raw`// Managed by beans-memory install.
const ENTRY = "C:\\tools\\beans-memory\\src\\plugin.ts";`}\n`,
    );

    install({ home, targets: ["opencode"], packageRoot, bunPath });

    expect(readdirSync(pluginsDirectory)).toEqual(["custom.ts"]);
    expect(readFileSync(loader, "utf8")).toContain("noop");
  });

  test("leaves an unmanaged loader untouched", () => {
    const home = makeHome("opencode-custom");
    const pluginsDirectory = join(home, ".config", "opencode", "plugins");
    mkdirSync(pluginsDirectory, { recursive: true });
    const loader = join(pluginsDirectory, "custom.ts");
    const original = `${String.raw`const ENTRY = "C:\tools\beans-memory\src\plugin.ts";`}\n`;
    writeFileSync(loader, original);

    const reports = install({ home, targets: ["opencode"], packageRoot, bunPath });

    expect(readFileSync(loader, "utf8")).toBe(original);
    expect(readdirSync(pluginsDirectory)).toEqual(["custom.ts"]);
    expect(reports.find((report) => report.target === "opencode")?.status).toBe("manual");
  });

  test("configures every target once and preserves the first backup", () => {
    const home = makeHome("all");
    const codexConfig = join(home, ".codex", "config.toml");
    const geminiConfig = join(home, ".gemini", "settings.json");
    const hermesConfig = join(home, ".hermes", "config.yaml");
    mkdirSync(join(home, ".codex"), { recursive: true });
    mkdirSync(join(home, ".gemini"), { recursive: true });
    mkdirSync(join(home, ".hermes"), { recursive: true });
    writeFileSync(codexConfig, 'model = "gpt-5"\n');
    writeFileSync(geminiConfig, '{"theme":"dark"}\n');
    writeFileSync(hermesConfig, "model: anthropic/claude\n");

    const targets = ["opencode", "claude", "codex", "gemini", "hermes"] as const;
    const reports = install({ home, targets: [...targets], packageRoot, bunPath });

    expect(reports.map((report) => report.target)).toEqual([...targets]);

    const codex = readFileSync(codexConfig, "utf8");
    expect(codex).toContain("model = \"gpt-5\"");
    expect(codex.match(/\[mcp_servers\.beans_memory\]/g)?.length).toBe(1);
    expect(readFileSync(`${codexConfig}.beans-memory.bak`, "utf8")).toBe('model = "gpt-5"\n');
    expect(readFileSync(`${geminiConfig}.beans-memory.bak`, "utf8")).toBe('{"theme":"dark"}\n');
    expect(readFileSync(`${hermesConfig}.beans-memory.bak`, "utf8")).toBe("model: anthropic/claude\n");

    const gemini = JSON.parse(readFileSync(geminiConfig, "utf8")) as {
      theme: string;
      mcpServers: Record<string, { command: string; args: string[] }>;
    };
    expect(gemini.theme).toBe("dark");
    expect(gemini.mcpServers["beans-memory"]?.command).toBe(bunPath);
    expect(gemini.mcpServers["beans-memory"]?.args[0]).toBe(join(packageRoot, "src", "mcp.ts"));

    const hermes = readFileSync(hermesConfig, "utf8");
    expect(hermes).toContain("model: anthropic/claude");
    expect(hermes.match(/# beans-memory begin/g)?.length).toBe(1);
    expect(existsSync(join(home, ".hermes", "skills", "beans-memory", "SKILL.md"))).toBe(true);

    const before = snapshot([codexConfig, geminiConfig, hermesConfig]);
    install({ home, targets: [...targets], packageRoot, bunPath });
    expect(snapshot([codexConfig, geminiConfig, hermesConfig])).toEqual(before);

    expect(readFileSync(`${codexConfig}.beans-memory.bak`, "utf8")).toBe('model = "gpt-5"\n');
    expect(readFileSync(`${geminiConfig}.beans-memory.bak`, "utf8")).toBe('{"theme":"dark"}\n');
    expect(readFileSync(`${hermesConfig}.beans-memory.bak`, "utf8")).toBe("model: anthropic/claude\n");
  });

  test("leaves existing MCP mappings alone when there is no managed block", () => {
    const home = makeHome("conflicts");
    mkdirSync(join(home, ".gemini"), { recursive: true });
    mkdirSync(join(home, ".hermes"), { recursive: true });
    mkdirSync(join(home, ".codex"), { recursive: true });

    const geminiConfig = join(home, ".gemini", "settings.json");
    writeFileSync(geminiConfig, "not json");
    const hermesConfig = join(home, ".hermes", "config.yaml");
    writeFileSync(hermesConfig, "mcp_servers:\n  other:\n    command: other\n");
    const codexConfig = join(home, ".codex", "config.toml");
    writeFileSync(codexConfig, '[mcp_servers."beans_memory"]\ncommand = "other"\n');

    const reports = install({
      home,
      targets: ["codex", "gemini", "hermes"],
      packageRoot,
      bunPath,
    });

    expect(readFileSync(geminiConfig, "utf8")).toBe("not json");
    expect(readFileSync(hermesConfig, "utf8")).toBe("mcp_servers:\n  other:\n    command: other\n");
    const codexText = readFileSync(codexConfig, "utf8");
    expect(codexText).toContain('[mcp_servers."beans_memory"]\ncommand = "other"');
    expect(codexText).toContain("[sandbox_workspace_write]");
    expect(codexText).not.toContain(JSON.stringify(join(home, ".local", "share", "beans-memory")));
    expect(reports.find((report) => report.target === "gemini")?.status).toBe("manual");
    expect(reports.find((report) => report.target === "hermes")?.status).toBe("manual");
    expect(reports.find((report) => report.target === "codex")?.status).toBe("skipped");
  });

  test("keeps a non-object Gemini mcpServers value", () => {
    const home = makeHome("gemini-shape");
    mkdirSync(join(home, ".gemini"), { recursive: true });
    const config = join(home, ".gemini", "settings.json");
    const original = '{"mcpServers":"keep-this"}\n';
    writeFileSync(config, original);

    const reports = install({ home, targets: ["gemini"], packageRoot, bunPath });

    expect(readFileSync(config, "utf8")).toBe(original);
    expect(reports[0]?.status).toBe("manual");
  });

  test("keeps an existing null Gemini server entry while adding hooks", () => {
    const home = makeHome("gemini-null");
    mkdirSync(join(home, ".gemini"), { recursive: true });
    const config = join(home, ".gemini", "settings.json");
    const original = '{"mcpServers":{"beans-memory":null},"theme":"dark"}\n';
    writeFileSync(config, original);

    const reports = install({ home, targets: ["gemini"], packageRoot, bunPath });

    const parsed = JSON.parse(readFileSync(config, "utf8")) as Record<string, any>;
    expect(parsed.mcpServers["beans-memory"]).toBeNull();
    expect(parsed.theme).toBe("dark");
    expect(JSON.stringify(parsed.hooks.BeforeAgent)).toContain("hook --client gemini");
    expect(reports[0]?.status).toBe("installed");
  });

  test("ignores commented Codex tables and quoted Hermes keys", () => {
    const home = makeHome("commented");
    mkdirSync(join(home, ".codex"), { recursive: true });
    mkdirSync(join(home, ".hermes"), { recursive: true });
    const codexConfig = join(home, ".codex", "config.toml");
    writeFileSync(codexConfig, '# [mcp_servers."beans_memory"]\nmodel = "gpt-5"\n');
    const hermesConfig = join(home, ".hermes", "config.yaml");
    const hermesOriginal = '"mcp_servers":\n  other:\n    command: other\n';
    writeFileSync(hermesConfig, hermesOriginal);

    const reports = install({ home, targets: ["codex", "hermes"], packageRoot, bunPath });

    expect(readFileSync(codexConfig, "utf8").match(/\[mcp_servers\.beans_memory\]/g)?.length).toBe(1);
    expect(readFileSync(hermesConfig, "utf8")).toBe(hermesOriginal);
    expect(reports.find((report) => report.target === "hermes")?.status).toBe("manual");
  });

  test("detects installed agents when no target is given", () => {
    const home = makeHome("detect");
    mkdirSync(join(home, ".config", "opencode"), { recursive: true });
    mkdirSync(join(home, ".codex"), { recursive: true });

    const reports = install({ home, packageRoot, bunPath });

    expect(reports.map((report) => report.target)).toEqual(["opencode", "codex"]);
  });

  test("fails when no agent is detected and no target is given", () => {
    const home = makeHome("empty");

    expect(() => install({ home, packageRoot, bunPath })).toThrow("Tidak ada agent yang terdeteksi");
  });

  test("installs auto-capture hooks for Claude, Codex, and Gemini", () => {
    const home = makeHome("hooks");
    install({ home, targets: ["claude", "codex", "gemini"], packageRoot, bunPath });

    const claude = JSON.parse(
      readFileSync(join(home, ".claude", "settings.json"), "utf8"),
    ) as Record<string, any>;
    expect(JSON.stringify(claude.hooks.UserPromptSubmit)).toContain(
      "hook --client claude --event prompt",
    );
    expect(JSON.stringify(claude.hooks.PostToolUse)).toContain("Write|Edit|MultiEdit");
    expect(JSON.stringify(claude.hooks.SessionStart)).toContain(
      "hook --client claude --event session-start",
    );

    const codex = JSON.parse(
      readFileSync(join(home, ".codex", "hooks.json"), "utf8"),
    ) as Record<string, any>;
    expect(JSON.stringify(codex.hooks.UserPromptSubmit)).toContain(
      "hook --client codex --event prompt",
    );
    expect(JSON.stringify(codex.hooks.PostToolUse)).toContain("apply_patch");
    expect(JSON.stringify(codex.hooks.SessionStart)).toContain(
      "hook --client codex --event session-start",
    );
    expect(existsSync(join(home, ".agents", "skills", "beans-memory", "SKILL.md"))).toBe(true);
    expect(readFileSync(join(home, ".codex", "config.toml"), "utf8")).toContain(
      JSON.stringify(join(home, ".local", "share", "beans-memory")),
    );

    const gemini = JSON.parse(
      readFileSync(join(home, ".gemini", "settings.json"), "utf8"),
    ) as Record<string, any>;
    expect(JSON.stringify(gemini.hooks.BeforeAgent)).toContain(
      "hook --client gemini --event prompt",
    );
    expect(JSON.stringify(gemini.hooks.AfterTool)).toContain("replace|write_file");
    expect(JSON.stringify(gemini.hooks.SessionStart)).toContain(
      "hook --client gemini --event session-start",
    );

    install({ home, targets: ["claude", "codex", "gemini"], packageRoot, bunPath });
    const text = [
      readFileSync(join(home, ".claude", "settings.json"), "utf8"),
      readFileSync(join(home, ".codex", "hooks.json"), "utf8"),
      readFileSync(join(home, ".gemini", "settings.json"), "utf8"),
    ].join("\n");
    expect(text.match(/hook --client claude --event prompt/g)?.length).toBe(1);
    expect(text.match(/hook --client codex --event prompt/g)?.length).toBe(1);
    expect(text.match(/hook --client gemini --event prompt/g)?.length).toBe(1);
  });

  test("keeps existing hooks and settings when adding auto-capture", () => {
    const home = makeHome("hooks-existing");
    mkdirSync(join(home, ".claude"), { recursive: true });
    mkdirSync(join(home, ".codex"), { recursive: true });
    mkdirSync(join(home, ".gemini"), { recursive: true });
    const claudeConfig = join(home, ".claude", "settings.json");
    writeFileSync(
      claudeConfig,
      JSON.stringify({
        theme: "dark",
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: "custom-stop" }] }],
        },
      }),
    );
    const codexHooks = join(home, ".codex", "hooks.json");
    writeFileSync(codexHooks, JSON.stringify({ hooks: { Stop: [] } }));
    const geminiConfig = join(home, ".gemini", "settings.json");
    writeFileSync(geminiConfig, JSON.stringify({ theme: "light", hooks: { AfterAgent: [] } }));

    install({ home, targets: ["claude", "codex", "gemini"], packageRoot, bunPath });

    const claude = JSON.parse(readFileSync(claudeConfig, "utf8")) as Record<string, any>;
    expect(claude.theme).toBe("dark");
    expect(claude.hooks.Stop[0].hooks[0].command).toBe("custom-stop");
    expect(JSON.stringify(claude.hooks.UserPromptSubmit)).toContain("hook --client claude");
    const codex = JSON.parse(readFileSync(codexHooks, "utf8")) as Record<string, any>;
    expect(codex.hooks.Stop).toEqual([]);
    expect(JSON.stringify(codex.hooks.UserPromptSubmit)).toContain("hook --client codex");
    const gemini = JSON.parse(readFileSync(geminiConfig, "utf8")) as Record<string, any>;
    expect(gemini.theme).toBe("light");
    expect(gemini.hooks.AfterAgent).toEqual([]);
    expect(JSON.stringify(gemini.hooks.BeforeAgent)).toContain("hook --client gemini");
  });

  test("handles a commented sandbox header and ignores commented paths", () => {
    const home = makeHome("codex-sandbox-comment");
    mkdirSync(join(home, ".codex"), { recursive: true });
    const config = join(home, ".codex", "config.toml");
    writeFileSync(
      config,
      `# writable_roots = ["${join(home, ".local", "share", "beans-memory")}"]\n[sandbox_workspace_write] # keep\nwritable_roots = []\n`,
    );

    install({ home, targets: ["codex"], packageRoot, bunPath });

    const text = readFileSync(config, "utf8");
    expect(text.match(/^\[sandbox_workspace_write\]/gm)?.length).toBe(1);
    const sandbox = text.slice(text.indexOf("[sandbox_workspace_write]"));
    expect(sandbox).toContain(JSON.stringify(join(home, ".local", "share", "beans-memory")));
  });

  test("handles a quoted sandbox table header", () => {
    const home = makeHome("codex-sandbox-quoted");
    mkdirSync(join(home, ".codex"), { recursive: true });
    const config = join(home, ".codex", "config.toml");
    writeFileSync(config, '["sandbox_workspace_write"]\nwritable_roots = []\n');

    install({ home, targets: ["codex"], packageRoot, bunPath });

    const text = readFileSync(config, "utf8");
    expect(text.match(/sandbox_workspace_write/g)?.length).toBe(1);
    const sandbox = text.slice(text.indexOf("sandbox_workspace_write"));
    expect(sandbox).toContain(JSON.stringify(join(home, ".local", "share", "beans-memory")));
  });

  test("uninstall preserves other handlers in the same hook group", () => {
    const home = makeHome("uninstall-mixed-hook");
    mkdirSync(join(home, ".claude"), { recursive: true });
    const config = join(home, ".claude", "settings.json");
    writeFileSync(
      config,
      JSON.stringify({
        hooks: {
          UserPromptSubmit: [
            {
              hooks: [
                { type: "command", command: "custom-handler" },
                {
                  type: "command",
                  command: "'/usr/local/bin/bun' '/tmp/beans/src/cli.ts' hook --client claude --event prompt",
                },
              ],
            },
          ],
        },
      }),
    );

    uninstall({ home, targets: ["claude"], packageRoot, bunPath });

    const parsed = JSON.parse(readFileSync(config, "utf8")) as Record<string, any>;
    const text = JSON.stringify(parsed.hooks.UserPromptSubmit);
    expect(text).toContain("custom-handler");
    expect(text).not.toContain("hook --client claude");
  });

  test("uninstall keeps a pre-existing Gemini MCP entry", () => {
    const home = makeHome("uninstall-custom-gemini");
    mkdirSync(join(home, ".gemini"), { recursive: true });
    const config = join(home, ".gemini", "settings.json");
    writeFileSync(
      config,
      JSON.stringify({
        mcpServers: {
          "beans-memory": { command: "custom-bun", args: ["custom-mcp.ts"] },
        },
      }),
    );

    uninstall({ home, targets: ["gemini"], packageRoot, bunPath });

    const parsed = JSON.parse(readFileSync(config, "utf8")) as Record<string, any>;
    expect(parsed.mcpServers["beans-memory"].command).toBe("custom-bun");
  });

  test("propagates a custom MEMORY_DB to all hook and MCP configuration", () => {
    const home = makeHome("claude-gemini-custom-db");
    mkdirSync(join(home, ".claude"), { recursive: true });
    mkdirSync(join(home, ".codex"), { recursive: true });
    mkdirSync(join(home, ".gemini"), { recursive: true });
    const custom = join(home, "custom data", "memory.db");
    const previous = process.env.MEMORY_DB;
    process.env.MEMORY_DB = custom;
    let reports;
    try {
      reports = install({ home, targets: ["claude", "codex", "gemini"], packageRoot, bunPath });
    } finally {
      if (previous === undefined) delete process.env.MEMORY_DB;
      else process.env.MEMORY_DB = previous;
    }

    const claude = JSON.parse(
      readFileSync(join(home, ".claude", "settings.json"), "utf8"),
    ) as Record<string, any>;
    const codexHooks = readFileSync(join(home, ".codex", "hooks.json"), "utf8");
    const codexConfig = readFileSync(join(home, ".codex", "config.toml"), "utf8");
    const geminiText = readFileSync(join(home, ".gemini", "settings.json"), "utf8");
    const gemini = JSON.parse(geminiText) as Record<string, any>;

    const escapedCustom = JSON.stringify(custom).slice(1, -1);
    expect(JSON.stringify(claude.hooks)).toContain("--event prompt --db");
    expect(JSON.stringify(claude.hooks)).toContain(escapedCustom);
    expect(codexHooks).toContain("--event prompt --db");
    expect(codexHooks).toContain(escapedCustom);
    expect(geminiText).toContain("--event prompt --db");
    expect(geminiText).toContain(escapedCustom);
    expect(codexConfig).toContain(`env = { MEMORY_DB = ${JSON.stringify(custom)} }`);
    expect(gemini.mcpServers["beans-memory"].env.MEMORY_DB).toBe(custom);
    expect(reports.find((report) => report.target === "claude")?.detail).toContain(
      "-e MEMORY_DB=",
    );
    expect(reports.find((report) => report.target === "claude")?.detail).toContain(custom);
  });

  test("updates an existing managed Gemini server and hook with MEMORY_DB", () => {
    const home = makeHome("gemini-existing-managed");
    mkdirSync(join(home, ".gemini"), { recursive: true });
    const config = join(home, ".gemini", "settings.json");
    const installWithDb = (dbPath?: string) => {
      const previous = process.env.MEMORY_DB;
      try {
        if (dbPath === undefined) delete process.env.MEMORY_DB;
        else process.env.MEMORY_DB = dbPath;
        install({ home, targets: ["gemini"], packageRoot, bunPath });
      } finally {
        if (previous === undefined) delete process.env.MEMORY_DB;
        else process.env.MEMORY_DB = previous;
      }
    };
    writeFileSync(
      config,
      JSON.stringify({
        hooks: {
          BeforeAgent: [
            {
              matcher: "custom-matcher",
              hooks: [
                {
                  type: "command",
                  command: `${bunPath} ${join(packageRoot, "src", "cli.ts")} hook --client gemini --event prompt`,
                },
              ],
            },
          ],
        },
        mcpServers: {
          "beans-memory": {
            command: bunPath,
            args: [join(packageRoot, "src", "mcp.ts")],
            timeout: 30000,
            trust: false,
          },
        },
      }),
    );
    const custom = join(home, "custom-data", "memory.db");
    installWithDb(custom);

    const installed = JSON.parse(readFileSync(config, "utf8")) as Record<string, any>;
    expect(installed.mcpServers["beans-memory"].env.MEMORY_DB).toBe(custom);
    expect(installed.hooks.BeforeAgent[0].matcher).toBe("custom-matcher");
    expect(JSON.stringify(installed.hooks)).toContain("--event prompt --db");
    expect(JSON.stringify(installed.hooks)).toContain(JSON.stringify(custom).slice(1, -1));
    expect(JSON.stringify(installed.hooks).match(/hook --client gemini --event prompt/g)).toHaveLength(
      1,
    );

    const changed = join(home, "other-data", "memory.db");
    installWithDb(changed);
    const updated = JSON.parse(readFileSync(config, "utf8")) as Record<string, any>;
    expect(updated.mcpServers["beans-memory"].env.MEMORY_DB).toBe(changed);
    expect(JSON.stringify(updated.hooks)).toContain("--event prompt --db");
    expect(JSON.stringify(updated.hooks)).toContain(JSON.stringify(changed).slice(1, -1));
    expect(JSON.stringify(updated.hooks)).not.toContain(JSON.stringify(custom).slice(1, -1));
    expect(updated.hooks.BeforeAgent[0].matcher).toBe("custom-matcher");
    expect(JSON.stringify(updated.hooks).match(/hook --client gemini --event prompt/g)).toHaveLength(
      1,
    );

    installWithDb();
    const reset = JSON.parse(readFileSync(config, "utf8")) as Record<string, any>;
    expect(reset.mcpServers["beans-memory"].env?.MEMORY_DB).toBeUndefined();
    expect(JSON.stringify(reset.hooks)).not.toContain("--db");
    expect(JSON.stringify(reset.hooks)).not.toContain(JSON.stringify(changed).slice(1, -1));
    expect(reset.hooks.BeforeAgent[0].matcher).toBe("custom-matcher");
    expect(JSON.stringify(reset.hooks).match(/hook --client gemini --event prompt/g)).toHaveLength(1);
  });

  test("uses a custom MEMORY_DB folder for the Codex sandbox", () => {
    const home = makeHome("codex-custom-db");
    const custom = join(home, "custom-data", "memory.db");
    const previous = process.env.MEMORY_DB;
    process.env.MEMORY_DB = custom;
    try {
      install({ home, targets: ["codex"], packageRoot, bunPath });
    } finally {
      if (previous === undefined) delete process.env.MEMORY_DB;
      else process.env.MEMORY_DB = previous;
    }

    const text = readFileSync(join(home, ".codex", "config.toml"), "utf8");
    expect(text).toContain(JSON.stringify(join(home, "custom-data")));
    expect(text).toContain("MEMORY_DB");
    const hooks = readFileSync(join(home, ".codex", "hooks.json"), "utf8");
    expect(hooks).toContain("--db");
    expect(hooks).toContain(JSON.stringify(custom).slice(1, -1));
    expect(existsSync(join(home, "custom-data"))).toBe(true);
  });

  test("uninstall uses the same custom MEMORY_DB configuration", () => {
    const home = makeHome("codex-uninstall-custom-db");
    const custom = join(home, "custom-data", "memory.db");
    const previous = process.env.MEMORY_DB;
    process.env.MEMORY_DB = custom;
    try {
      install({ home, targets: ["codex"], packageRoot, bunPath });
      uninstall({ home, targets: ["codex"], packageRoot, bunPath });
    } finally {
      if (previous === undefined) delete process.env.MEMORY_DB;
      else process.env.MEMORY_DB = previous;
    }

    const config = readFileSync(join(home, ".codex", "config.toml"), "utf8");
    const hooks = readFileSync(join(home, ".codex", "hooks.json"), "utf8");
    expect(config).not.toContain("MEMORY_DB");
    expect(config).not.toContain(join(home, "custom-data"));
    expect(hooks).not.toContain("--db");
  });

  test("uninstall finds the installed custom MEMORY_DB without the env", () => {
    const home = makeHome("codex-uninstall-without-env");
    const custom = join(home, "custom-data", "memory.db");
    const previous = process.env.MEMORY_DB;
    process.env.MEMORY_DB = custom;
    try {
      install({ home, targets: ["codex"], packageRoot, bunPath });
    } finally {
      if (previous === undefined) delete process.env.MEMORY_DB;
      else process.env.MEMORY_DB = previous;
    }
    try {
      delete process.env.MEMORY_DB;
      uninstall({ home, targets: ["codex"], packageRoot, bunPath });
    } finally {
      if (previous !== undefined) process.env.MEMORY_DB = previous;
    }

    const config = readFileSync(join(home, ".codex", "config.toml"), "utf8");
    expect(config).not.toContain(join(home, "custom-data"));
  });

  test("uninstall keeps a pre-existing writable root and its commas", () => {
    const home = makeHome("codex-preexisting-root");
    mkdirSync(join(home, ".codex"), { recursive: true });
    const config = join(home, ".codex", "config.toml");
    const existing = join(home, "existing,root");
    writeFileSync(
      config,
      `[sandbox_workspace_write]\nwritable_roots = [${JSON.stringify(existing)}]\n`,
    );

    install({ home, targets: ["codex"], packageRoot, bunPath });
    uninstall({ home, targets: ["codex"], packageRoot, bunPath });

    const text = readFileSync(config, "utf8");
    expect(text).toContain(JSON.stringify(existing));
    expect(text).not.toContain(JSON.stringify(join(home, ".local", "share", "beans-memory")));
  });

  test("uninstall removes the recorded root even when MEMORY_DB changes", () => {
    const home = makeHome("codex-root-recorded");
    const previous = process.env.MEMORY_DB;
    delete process.env.MEMORY_DB;
    try {
      install({ home, targets: ["codex"], packageRoot, bunPath });
    } finally {
      if (previous !== undefined) process.env.MEMORY_DB = previous;
    }

    process.env.MEMORY_DB = join(home, "different", "memory.db");
    try {
      uninstall({ home, targets: ["codex"], packageRoot, bunPath });
    } finally {
      if (previous === undefined) delete process.env.MEMORY_DB;
      else process.env.MEMORY_DB = previous;
    }

    const config = readFileSync(join(home, ".codex", "config.toml"), "utf8");
    expect(config).not.toContain(JSON.stringify(join(home, ".local", "share", "beans-memory")));
  });

  test("records a root added to a sandbox table without writable_roots", () => {
    const home = makeHome("codex-root-no-key");
    mkdirSync(join(home, ".codex"), { recursive: true });
    const config = join(home, ".codex", "config.toml");
    writeFileSync(config, "[sandbox_workspace_write]\n");

    install({ home, targets: ["codex"], packageRoot, bunPath });
    const root = join(home, ".local", "share", "beans-memory");
    expect(readFileSync(config, "utf8")).toContain(JSON.stringify(root));

    uninstall({ home, targets: ["codex"], packageRoot, bunPath });
    expect(readFileSync(config, "utf8")).not.toContain(JSON.stringify(root));
  });

  test("removes a recorded root with an inline comment", () => {
    const home = makeHome("codex-root-comment");
    mkdirSync(join(home, ".codex"), { recursive: true });
    const config = join(home, ".codex", "config.toml");
    writeFileSync(config, "[sandbox_workspace_write]\nwritable_roots = []\n");

    install({ home, targets: ["codex"], packageRoot, bunPath });
    const root = join(home, ".local", "share", "beans-memory");
    writeFileSync(
      config,
      readFileSync(config, "utf8").replace(
        /^(writable_roots = \[.*\])$/m,
        "$1 # keep this note",
      ),
    );

    uninstall({ home, targets: ["codex"], packageRoot, bunPath });
    expect(readFileSync(config, "utf8")).not.toContain(JSON.stringify(root));
  });

  test("keeps the managed block when writable_roots cannot be parsed", () => {
    const home = makeHome("codex-root-unparsed");
    mkdirSync(join(home, ".codex"), { recursive: true });
    const config = join(home, ".codex", "config.toml");
    writeFileSync(config, "[sandbox_workspace_write]\nwritable_roots = []\n");

    install({ home, targets: ["codex"], packageRoot, bunPath });
    const root = join(home, ".local", "share", "beans-memory");
    writeFileSync(
      config,
      readFileSync(config, "utf8").replace(
        /^writable_roots = \[.*\]$/m,
        `writable_roots = [\n  # keep ]\n  ${JSON.stringify(root)},\n]`,
      ),
    );

    const reports = uninstall({ home, targets: ["codex"], packageRoot, bunPath });
    const text = readFileSync(config, "utf8");
    expect(reports.find((report) => report.target === "codex")?.status).toBe("manual");
    expect(text).toContain("# beans-memory begin");
    expect(text).toContain(JSON.stringify(root));
    expect(reports.find((report) => report.target === "codex")?.detail).toContain(
      "writable_roots tidak bisa dibaca",
    );
  });

  test("uninstall removes managed hooks/config but keeps custom entries", () => {
    const home = makeHome("uninstall");
    mkdirSync(join(home, ".claude"), { recursive: true });
    mkdirSync(join(home, ".codex"), { recursive: true });
    mkdirSync(join(home, ".gemini"), { recursive: true });
    mkdirSync(join(home, ".hermes"), { recursive: true });
    const claudeConfig = join(home, ".claude", "settings.json");
    writeFileSync(
      claudeConfig,
      JSON.stringify({
        theme: "dark",
        hooks: { Stop: [{ hooks: [{ type: "command", command: "custom-stop" }] }] },
      }),
    );
    const geminiConfig = join(home, ".gemini", "settings.json");
    writeFileSync(geminiConfig, JSON.stringify({ theme: "light" }));

    install({
      home,
      targets: ["opencode", "claude", "codex", "gemini", "hermes"],
      packageRoot,
      bunPath,
    });
    const reports = uninstall({
      home,
      targets: ["opencode", "claude", "codex", "gemini", "hermes"],
      packageRoot,
      bunPath,
    });

    expect(reports.find((report) => report.target === "claude")?.detail).toContain(
      "claude mcp remove beans_memory",
    );

    expect(
      existsSync(join(home, ".config", "opencode", "plugins", "beans-memory", "index.ts")),
    ).toBe(false);
    const claude = JSON.parse(readFileSync(claudeConfig, "utf8")) as Record<string, any>;
    expect(claude.theme).toBe("dark");
    expect(JSON.stringify(claude.hooks?.Stop ?? [])).toContain("custom-stop");
    expect(JSON.stringify(claude.hooks ?? {})).not.toContain("--client claude");
    const gemini = JSON.parse(readFileSync(geminiConfig, "utf8")) as Record<string, any>;
    expect(gemini.theme).toBe("light");
    expect(JSON.stringify(gemini.hooks ?? {})).not.toContain("--client gemini");
    expect(gemini.mcpServers?.["beans-memory"]).toBeUndefined();
    const codex = readFileSync(join(home, ".codex", "config.toml"), "utf8");
    expect(codex).not.toContain("# beans-memory begin");
    expect(codex).not.toContain(join(home, ".local", "share", "beans-memory"));
  });

  test("dry run writes nothing", () => {
    const home = makeHome("dry-run");

    const reports = install({
      home,
      targets: ["opencode", "claude", "codex", "gemini", "hermes"],
      packageRoot,
      bunPath,
      dryRun: true,
    });

    expect(existsSync(join(home, ".config"))).toBe(false);
    expect(existsSync(join(home, ".claude"))).toBe(false);
    expect(existsSync(join(home, ".codex"))).toBe(false);
    expect(existsSync(join(home, ".gemini"))).toBe(false);
    expect(existsSync(join(home, ".hermes"))).toBe(false);
    expect(reports.every((report) => report.detail.startsWith("[dry-run]"))).toBe(true);
  });

  test("dry run leaves an existing install unchanged", () => {
    const home = makeHome("dry-run-existing");
    const targets = ["opencode", "codex", "gemini", "hermes"] as const;
    install({ home, targets: [...targets], packageRoot, bunPath });

    const paths = [
      join(home, ".config", "opencode", "plugins", "beans-memory", "index.ts"),
      join(home, ".codex", "config.toml"),
      join(home, ".gemini", "settings.json"),
      join(home, ".hermes", "config.yaml"),
    ];
    const before = snapshot(paths);

    install({ home, targets: [...targets], packageRoot, bunPath, dryRun: true });

    expect(snapshot(paths)).toEqual(before);
  });
});

describe("install command", () => {
  test("runs from the CLI without opening the database", () => {
    const home = makeHome("cli");
    const cli = join(import.meta.dir, "..", "src", "cli.ts");
    const blocked = join(home, "blocked");
    writeFileSync(blocked, "not a directory");

    const result = Bun.spawnSync({
      cmd: [process.execPath, cli, "install", "--opencode"],
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        MEMORY_DB: join(blocked, "memory.db"),
      },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(result.exitCode).toBe(0);
    expect(existsSync(join(home, ".config", "opencode", "plugins", "beans-memory", "index.ts"))).toBe(
      true,
    );
  });
});
