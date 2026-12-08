#!/usr/bin/env node

import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { installGitHooks } from "../scripts/install-git-hooks.js";
import { refreshMapCli } from "../scripts/refresh-map.js";
import { buildMcpConfig, writeClaudeSkill, writeMcpConfig } from "./claude.js";
import { startServer } from "./server.js";

/**
 * Parse CLI subcommand and `--key value` / `--flag` options.
 */
export function parseArgs(argv = []) {
  const [command = "serve", ...rest] = argv;
  const options = {};

  for (let index = 0; index < rest.length; index += 1) {
    const value = rest[index];
    if (!value.startsWith("--")) {
      continue;
    }

    const key = value.slice(2);
    const next = rest[index + 1];

    if (!next || next.startsWith("--")) {
      options[key] = true;
      continue;
    }

    options[key] = next;
    index += 1;
  }

  return { command, options };
}

function printHelp(stdout = process.stdout) {
  stdout.write(`project-context-map-mcp

Commands:
  serve [--project-root <path>]
  refresh [--project-root <path>]
  install-hooks [--project-root <path>]
  configure-claude [--project-root <path>] [--server-name <name>] [--command <cmd>]
  print-mcp-config [--project-root <path>] [--server-name <name>] [--command <cmd>]
  help
`);
}

/**
 * Execute a CLI command and return an exit code (or null when running stdio server).
 */
export async function runCli(argv = process.argv.slice(2), io = {}) {
  const stdout = io.stdout || process.stdout;
  const { command, options } = parseArgs(argv);
  const projectRoot = options["project-root"] || process.cwd();

  if (command === "help" || command === "--help" || command === "-h") {
    printHelp(stdout);
    return 0;
  }

  if (command === "serve") {
    if (options["project-root"]) {
      process.env.PROJECT_ROOT = projectRoot;
    }
    const start = io.startServer || startServer;
    await start();
    return null;
  }

  if (command === "refresh") {
    refreshMapCli(projectRoot);
    return 0;
  }

  if (command === "install-hooks") {
    installGitHooks(projectRoot);
    return 0;
  }

  if (command === "configure-claude") {
    const skillPath = writeClaudeSkill(projectRoot);
    const configPath = writeMcpConfig(projectRoot, {
      projectRoot: ".",
      serverName: options["server-name"] || "project-context-map",
      command: options.command || "project-context-map-mcp"
    });

    stdout.write(
      `${JSON.stringify(
        {
          message: "Claude Code skill and .mcp.json created.",
          skillPath,
          configPath
        },
        null,
        2
      )}\n`
    );
    return 0;
  }

  if (command === "print-mcp-config") {
    stdout.write(
      `${JSON.stringify(
        buildMcpConfig({
          projectRoot: options["project-root"] || ".",
          serverName: options["server-name"] || "project-context-map",
          command: options.command || "project-context-map-mcp"
        }),
        null,
        2
      )}\n`
    );
    return 0;
  }

  printHelp(stdout);
  return 1;
}

function isExecutedDirectly() {
  if (!process.argv[1]) {
    return false;
  }
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  try {
    const exitCode = await runCli(process.argv.slice(2));
    if (typeof exitCode === "number") {
      process.exit(exitCode);
    }
  } catch (error) {
    process.stderr.write(`${error?.stack || String(error)}\n`);
    process.exit(1);
  }
}
