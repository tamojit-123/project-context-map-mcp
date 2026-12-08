import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "@jest/globals";
import { parseArgs, runCli } from "../src/cli.js";
import { cleanupTempProject, createTempProject, writeFile } from "./helpers.js";

const tempProjects = [];
const originalProjectRootEnv = process.env.PROJECT_ROOT;

afterEach(() => {
  if (originalProjectRootEnv === undefined) {
    delete process.env.PROJECT_ROOT;
  } else {
    process.env.PROJECT_ROOT = originalProjectRootEnv;
  }

  for (const root of tempProjects.splice(0)) {
    cleanupTempProject(root);
  }
});

function createBufferWriter() {
  let output = "";
  return {
    stream: {
      write(chunk) {
        output += String(chunk);
      }
    },
    read() {
      return output;
    }
  };
}

describe("cli", () => {
  test("parseArgs defaults to serve and parses key-value and boolean options", () => {
    expect(parseArgs([])).toEqual({ command: "serve", options: {} });
    expect(
      parseArgs([
        "configure-claude",
        "--project-root",
        "/tmp/demo",
        "--dry-run",
        "--server-name",
        "custom-map"
      ])
    ).toEqual({
      command: "configure-claude",
      options: {
        "project-root": "/tmp/demo",
        "dry-run": true,
        "server-name": "custom-map"
      }
    });
  });

  test("runCli help and unknown commands return expected exit codes", async () => {
    const helpWriter = createBufferWriter();
    const helpCode = await runCli(["help"], { stdout: helpWriter.stream });
    expect(helpCode).toBe(0);
    expect(helpWriter.read()).toContain("Commands:");

    const unknownWriter = createBufferWriter();
    const unknownCode = await runCli(["unknown-cmd"], { stdout: unknownWriter.stream });
    expect(unknownCode).toBe(1);
    expect(unknownWriter.read()).toContain("project-context-map-mcp");
  });

  test("runCli print-mcp-config outputs valid JSON config with custom options", async () => {
    const writer = createBufferWriter();
    const code = await runCli(
      ["print-mcp-config", "--project-root", "/repo", "--server-name", "ctx", "--command", "npx"],
      { stdout: writer.stream }
    );

    expect(code).toBe(0);
    expect(JSON.parse(writer.read())).toEqual({
      mcpServers: {
        ctx: {
          command: "npx",
          args: ["serve", "--project-root", "/repo"],
          env: {}
        }
      }
    });
  });

  test("runCli configure-claude, refresh, and install-hooks write artifacts for target project", async () => {
    const root = createTempProject();
    tempProjects.push(root);
    writeFile(root, "src/index.js", "export const ready = true;\n");
    execFileSync("git", ["init"], { cwd: root, stdio: "ignore" });

    const configWriter = createBufferWriter();
    const configCode = await runCli(["configure-claude", "--project-root", root], {
      stdout: configWriter.stream
    });
    expect(configCode).toBe(0);
    expect(JSON.parse(configWriter.read())).toMatchObject({
      message: "Claude Code skill and .mcp.json created."
    });
    expect(fs.existsSync(path.join(root, ".mcp.json"))).toBe(true);
    expect(fs.existsSync(path.join(root, ".claude", "skills", "project-context-map", "SKILL.md"))).toBe(true);

    const refreshCode = await runCli(["refresh", "--project-root", root]);
    expect(refreshCode).toBe(0);
    expect(fs.existsSync(path.join(root, ".project-map.json"))).toBe(true);
    expect(fs.existsSync(path.join(root, ".project.md"))).toBe(true);

    const hooksCode = await runCli(["install-hooks", "--project-root", root]);
    expect(hooksCode).toBe(0);
    expect(fs.existsSync(path.join(root, ".git", "hooks", "post-commit"))).toBe(true);
  });

  test("runCli serve sets PROJECT_ROOT and calls injected startServer", async () => {
    let started = 0;
    const code = await runCli(["serve", "--project-root", "/tmp/custom-root"], {
      startServer: async () => {
        started += 1;
      }
    });

    expect(code).toBeNull();
    expect(started).toBe(1);
    expect(process.env.PROJECT_ROOT).toBe("/tmp/custom-root");
  });
});
