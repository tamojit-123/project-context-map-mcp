import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, test } from "@jest/globals";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";
import { cleanupTempProject, createTempProject, writeFile } from "./helpers.js";

const cleanups = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    await fn();
  }
});

async function createConnectedClient() {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createServer();
  const client = new Client({ name: "test-client", version: "0.1.0" });

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  cleanups.push(async () => {
    await client.close();
    await server.close();
  });

  return client;
}

describe("MCP server validation and error handling", () => {
  test("rejects invalid limit, days, and paths arguments with structured isError responses", async () => {
    const root = createTempProject();
    cleanups.push(() => cleanupTempProject(root));
    writeFile(root, "src/index.js", "export const x = 1;\n");

    const client = await createConnectedClient();

    const badLimit = await client.callTool({
      name: "find_relevant_files",
      arguments: { projectRoot: root, task: "index", limit: "abc" }
    });
    expect(badLimit.isError).toBe(true);
    expect(JSON.parse(badLimit.content[0].text).error).toContain('Invalid "limit"');

    const badDays = await client.callTool({
      name: "get_recent_git_changes",
      arguments: { projectRoot: root, days: -2 }
    });
    expect(badDays.isError).toBe(true);
    expect(JSON.parse(badDays.content[0].text).error).toContain('Invalid "days"');

    const badPaths = await client.callTool({
      name: "read_files_sparse",
      arguments: { projectRoot: root, paths: "src/index.js" }
    });
    expect(badPaths.isError).toBe(true);
    expect(JSON.parse(badPaths.content[0].text).error).toContain('Invalid "paths"');
  });

  test("returns structured isError when write_and_log attempts to escape project root", async () => {
    const root = createTempProject();
    cleanups.push(() => cleanupTempProject(root));

    const client = await createConnectedClient();
    const res = await client.callTool({
      name: "write_and_log",
      arguments: { projectRoot: root, path: "../escape.txt", content: "nope" }
    });

    expect(res.isError).toBe(true);
    expect(JSON.parse(res.content[0].text).error).toContain("Refusing to write outside the project root.");
  });

  test("returns structured isError for unknown tool names", async () => {
    const client = await createConnectedClient();
    const res = await client.callTool({
      name: "nonexistent_tool",
      arguments: {}
    });

    expect(res.isError).toBe(true);
    expect(JSON.parse(res.content[0].text).error).toContain("Unknown tool: nonexistent_tool");
  });

  test("serves full project context workflow across all MCP tools", async () => {
    const root = createTempProject();
    cleanups.push(() => cleanupTempProject(root));

    writeFile(
      root,
      "package.json",
      `${JSON.stringify({ name: "mcp-e2e", dependencies: { "@modelcontextprotocol/sdk": "^1.12.1" } }, null, 2)}\n`
    );
    writeFile(root, "src/auth.js", 'import { verifyToken } from "./token.js";\nexport function login() { return verifyToken(); }\n');
    writeFile(root, "src/token.js", "export function verifyToken() { return true; }\n");
    writeFile(root, "config/settings.json", '{ "env": "test" }\n');

    execFileSync("git", ["init"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["add", "."], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "feat: add auth login flow"], { cwd: root, stdio: "ignore" });

    const client = await createConnectedClient();

    const refreshRes = await client.callTool({
      name: "refresh_project_map",
      arguments: { projectRoot: root }
    });
    const refreshPayload = JSON.parse(refreshRes.content[0].text);
    expect(refreshPayload.message).toBe("Project map refreshed.");
    expect(refreshPayload.totalFiles).toBe(4);

    const summaryRes = await client.callTool({
      name: "get_project_summary",
      arguments: { projectRoot: root }
    });
    const summaryPayload = JSON.parse(summaryRes.content[0].text);
    expect(summaryPayload.techStack).toContain("nodejs");
    expect(summaryPayload.stats.totalFiles).toBe(4);

    const contextRes = await client.callTool({
      name: "read_project_context",
      arguments: { projectRoot: root }
    });
    const contextPayload = JSON.parse(contextRes.content[0].text);
    expect(contextPayload.content).toContain("# Project Context");
    expect(contextPayload.content).toContain("src/auth.js");

    const topologyRes = await client.callTool({
      name: "query_topology",
      arguments: { projectRoot: root, query: "auth login", limit: 5 }
    });
    const topologyPayload = JSON.parse(topologyRes.content[0].text);
    expect(topologyPayload.matchedPaths).toContain("src/auth.js");
    expect(topologyPayload.topology).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "src/auth.js",
          dependencies: ["src/token.js"]
        })
      ])
    );

    const relevantRes = await client.callTool({
      name: "find_relevant_files",
      arguments: { projectRoot: root, task: "fix auth login", limit: 5 }
    });
    const relevantPayload = JSON.parse(relevantRes.content[0].text);
    expect(relevantPayload.matches[0].path).toBe("src/auth.js");

    const sparseRes = await client.callTool({
      name: "read_files_sparse",
      arguments: { projectRoot: root, paths: ["src/auth.js", "missing.js"] }
    });
    const sparsePayload = JSON.parse(sparseRes.content[0].text);
    expect(sparsePayload.files).toEqual([
      expect.objectContaining({ path: "src/auth.js", content: expect.stringContaining("verifyToken") }),
      { path: "missing.js", error: "Path is not indexed in the project topology." }
    ]);

    const moduleRes = await client.callTool({
      name: "get_module_context",
      arguments: { projectRoot: root, module: "src" }
    });
    expect(JSON.parse(moduleRes.content[0].text)).toMatchObject({
      module: expect.objectContaining({ name: "src", fileCount: 2 })
    });

    const missingModuleRes = await client.callTool({
      name: "get_module_context",
      arguments: { projectRoot: root, module: "nonexistent" }
    });
    expect(JSON.parse(missingModuleRes.content[0].text).error).toContain("Module not found");

    const explainRes = await client.callTool({
      name: "explain_file_role",
      arguments: { projectRoot: root, path: "src/token.js" }
    });
    expect(JSON.parse(explainRes.content[0].text)).toMatchObject({
      path: "src/token.js",
      module: "src",
      used_by: ["src/auth.js"]
    });

    const missingFileRes = await client.callTool({
      name: "explain_file_role",
      arguments: { projectRoot: root, path: "src/unknown.js" }
    });
    expect(JSON.parse(missingFileRes.content[0].text).error).toContain("File not found");

    const gitRes = await client.callTool({
      name: "get_recent_git_changes",
      arguments: { projectRoot: root, days: 5 }
    });
    const gitPayload = JSON.parse(gitRes.content[0].text);
    expect(gitPayload.isGitRepo).toBe(true);
    expect(gitPayload.commits[0].summary).toBe("feat: add auth login flow");

    const writeRes = await client.callTool({
      name: "write_and_log",
      arguments: {
        projectRoot: root,
        path: "src/token.js",
        content: "export function verifyToken() { return false; }\n",
        summary: "update token check"
      }
    });
    expect(JSON.parse(writeRes.content[0].text)).toMatchObject({
      path: "src/token.js",
      log: expect.objectContaining({
        entry: expect.stringContaining("src/token.js - update token check")
      })
    });
  });
});
