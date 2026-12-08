import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "@jest/globals";
import {
  appendChangeLog,
  buildProjectMap,
  explainFile,
  getModuleContext,
  readFilesSparse,
  refreshProjectMap,
  writeAndLog
} from "../src/indexer.js";
import { cleanupTempProject, createTempProject, writeFile } from "./helpers.js";

const tempProjects = [];

afterEach(() => {
  for (const root of tempProjects.splice(0)) {
    cleanupTempProject(root);
  }
});

function createSampleProject() {
  const root = createTempProject();
  tempProjects.push(root);

  writeFile(
    root,
    "package.json",
    `${JSON.stringify({ name: "sample-project", dependencies: { jest: "^30.3.0" }, devDependencies: { eslint: "^9.0.0" } }, null, 2)}\n`
  );
  writeFile(root, "src/index.js", 'import { helper } from "./helper.js";\nimport config from "../config/app.json";\nhelper(config);\n');
  writeFile(root, "src/helper.js", "export function helper(value) {\n  return value;\n}\n");
  writeFile(root, "config/app.json", '{\n  "name": "demo"\n}\n');
  writeFile(root, "README.md", "# Sample Project\n");

  return root;
}

describe("indexer", () => {
  test("buildProjectMap captures tech stack, dependencies, and internal topology", () => {
    const root = createSampleProject();

    const projectMap = buildProjectMap(root);

    expect(projectMap.project_summary.name).toBe(path.basename(root));
    expect(projectMap.project_summary.type).toBe("frontend");
    expect(projectMap.tech_stack).toContain("nodejs");
    expect(projectMap.stats.totalFiles).toBe(5);
    expect(projectMap.dependencies).toEqual(
      expect.arrayContaining([
        { ecosystem: "npm", name: "eslint" },
        { ecosystem: "npm", name: "jest" }
      ])
    );
    expect(projectMap.entrypoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "package.json" }),
        expect.objectContaining({ path: "src/index.js" })
      ])
    );
    expect(projectMap.topology.edges).toEqual(
      expect.arrayContaining([
        {
          from: "src/index.js",
          to: "config/app.json",
          type: "import"
        },
        {
          from: "src/index.js",
          to: "src/helper.js",
          type: "import"
        }
      ])
    );
    expect(projectMap.topology.externalDependencies).toEqual([]);
  });

  test("refreshProjectMap writes all generated project map artifacts", () => {
    const root = createSampleProject();

    const result = refreshProjectMap(root);

    expect(fs.existsSync(result.jsonPath)).toBe(true);
    expect(fs.existsSync(result.markdownPath)).toBe(true);
    expect(fs.existsSync(result.projectMarkdownPath)).toBe(true);
    expect(fs.readFileSync(result.markdownPath, "utf8")).toContain("# Project Context Map");
    expect(fs.readFileSync(result.projectMarkdownPath, "utf8")).toContain("## Change Log");
  });

  test("readFilesSparse returns indexed content and rejects unindexed or outside files", () => {
    const root = createSampleProject();
    refreshProjectMap(root);

    const result = readFilesSparse(root, ["src/index.js", "missing.js", "../outside.js"]);

    expect(result.files).toEqual([
      expect.objectContaining({
        path: "src/index.js",
        content: expect.stringContaining('import { helper } from "./helper.js";')
      }),
      {
        path: "missing.js",
        error: "Path is not indexed in the project topology."
      },
      {
        path: "../outside.js",
        error: "Path is outside the project root."
      }
    ]);
  });

  test("getModuleContext and explainFile return focused context from the generated map", () => {
    const root = createSampleProject();
    refreshProjectMap(root);

    const moduleContext = getModuleContext(root, "src");
    const explained = explainFile(root, "src/helper.js");

    expect(moduleContext).toMatchObject({
      module: expect.objectContaining({ name: "src" })
    });
    expect(moduleContext.files.map((file) => file.path)).toEqual(expect.arrayContaining(["src/index.js", "src/helper.js"]));
    expect(moduleContext.likelyImpactArea).toEqual(expect.arrayContaining(["src/helper.js"]));
    expect(explained).toMatchObject({
      path: "src/helper.js",
      module: "src",
      recentCommits: []
    });
  });

  test("appendChangeLog and writeAndLog add entries while keeping writes inside the project", () => {
    const root = createSampleProject();
    refreshProjectMap(root);

    const appendResult = appendChangeLog(root, "manual update");
    const writeResult = writeAndLog(root, "notes/todo.md", "Remember the map", "add todo");
    const projectContext = fs.readFileSync(path.join(root, ".project.md"), "utf8");

    expect(appendResult.entry).toContain("manual update");
    expect(writeResult).toMatchObject({
      path: "notes/todo.md",
      bytesWritten: Buffer.byteLength("Remember the map", "utf8")
    });
    expect(fs.readFileSync(path.join(root, "notes/todo.md"), "utf8")).toBe("Remember the map");
    expect(projectContext).toContain("manual update");
    expect(projectContext).toContain("notes/todo.md - add todo");
  });

  test("writeAndLog preserves empty content and exact bytesWritten", () => {
    const root = createSampleProject();
    refreshProjectMap(root);

    const writeResult = writeAndLog(root, "notes/empty.txt", "", "empty file");

    expect(writeResult.bytesWritten).toBe(0);
    expect(fs.readFileSync(path.join(root, "notes/empty.txt"), "utf8")).toBe("");
  });

  test("loadProjectMap regenerates corrupted .project-map.json and tolerates invalid package.json", () => {
    const root = createSampleProject();
    refreshProjectMap(root);

    fs.writeFileSync(path.join(root, ".project-map.json"), "{ invalid json", "utf8");
    fs.writeFileSync(path.join(root, "package.json"), "{ broken", "utf8");

    const explained = explainFile(root, "src/helper.js");
    expect(explained).toMatchObject({ path: "src/helper.js", module: "src" });
  });

  test("writeAndLog refuses writes outside the project root", () => {
    const root = createSampleProject();

    expect(() => writeAndLog(root, "../escape.txt", "nope")).toThrow("Refusing to write outside the project root.");
  });

  test("writeAndLog refuses writes through symlinks pointing outside the project root", () => {
    const root = createSampleProject();
    const outsideDir = createTempProject("pcm-outside-");
    tempProjects.push(outsideDir);

    fs.symlinkSync(outsideDir, path.join(root, "linked-out"));

    expect(() => writeAndLog(root, "linked-out/escape.txt", "nope")).toThrow("Refusing to write outside the project root.");
    expect(fs.existsSync(path.join(outsideDir, "escape.txt"))).toBe(false);
  });

  test("captures side-effect imports, deduplicates module paths, avoids Mermaid ID collisions, and applies overrides", () => {
    const root = createSampleProject();
    writeFile(root, "src/a-b.js", 'import "./a_b.js";\n');
    writeFile(root, "src/a_b.js", "export const ok = true;\n");
    writeFile(
      root,
      ".project-map.overrides.json",
      JSON.stringify({
        files: { "src/a-b.js": { role: "Custom entrypoint", tags: ["custom"] } },
        modules: { src: { description: "Core source module" } }
      })
    );

    const { projectMap, projectMarkdownPath } = refreshProjectMap(root);
    const srcModule = projectMap.modules.find((m) => m.name === "src");
    const abFile = projectMap.files.find((f) => f.path === "src/a-b.js");
    const projectMd = fs.readFileSync(projectMarkdownPath, "utf8");

    expect(projectMap.topology.edges).toContainEqual({
      from: "src/a-b.js",
      to: "src/a_b.js",
      type: "import"
    });
    expect(srcModule.paths).toEqual([...new Set(srcModule.paths)]);
    expect(srcModule.description).toBe("Core source module");
    expect(abFile.role).toBe("Custom entrypoint");
    expect(abFile.tags).toEqual(["custom"]);
    expect(projectMd).toContain('["src/a-b.js"] --> ');
    expect(projectMd).toContain('["src/a_b.js"]');
  });

  test("extracts Python relative and project-root imports and populates module depends_on", () => {
    const root = createTempProject();
    tempProjects.push(root);

    writeFile(root, "requirements.txt", "fastapi==0.115.0\n");
    writeFile(root, "app/__init__.py", "");
    writeFile(
      root,
      "app/main.py",
      [
        "# from .ignored import skip_me",
        "import json, app.utils as utils",
        "from . import config",
        "from .service import run_service",
        "from ..shared.helpers import format_item"
      ].join("\n")
    );
    writeFile(root, "app/config.py", "DEBUG = True\n");
    writeFile(root, "app/utils.py", "def ok():\n    return True\n");
    writeFile(root, "app/service.py", "from .utils import ok\n");
    writeFile(root, "shared/__init__.py", "");
    writeFile(root, "shared/helpers.py", "def format_item(x):\n    return str(x)\n");

    const projectMap = buildProjectMap(root);

    expect(projectMap.tech_stack).toContain("python");
    expect(projectMap.topology.edges).toEqual(
      expect.arrayContaining([
        { from: "app/main.py", to: "app/config.py", type: "import" },
        { from: "app/main.py", to: "app/service.py", type: "import" },
        { from: "app/main.py", to: "app/utils.py", type: "import" },
        { from: "app/main.py", to: "shared/helpers.py", type: "import" },
        { from: "app/service.py", to: "app/utils.py", type: "import" }
      ])
    );
    expect(projectMap.topology.edges).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ to: "app/ignored.py" })])
    );
    expect(projectMap.topology.externalDependencies).toEqual([{ name: "json", count: 1 }]);

    const appModule = projectMap.modules.find((mod) => mod.name === "app");
    expect(appModule.depends_on).toEqual(["shared"]);
  });

  test("populates module depends_on across JS modules, respects module overrides, and skips generated map files", () => {
    const root = createSampleProject();
    writeFile(
      root,
      ".project-map.overrides.json",
      JSON.stringify({
        files: {
          "config/app.json": { module: "settings" }
        }
      })
    );

    const first = refreshProjectMap(root);
    const second = refreshProjectMap(root);

    const srcModule = second.projectMap.modules.find((mod) => mod.name === "src");
    const settingsModule = second.projectMap.modules.find((mod) => mod.name === "settings");

    expect(srcModule.depends_on).toEqual(["settings"]);
    expect(settingsModule).toMatchObject({ name: "settings", fileCount: 1 });
    expect(second.projectMap.stats.totalFiles).toBe(first.projectMap.stats.totalFiles);
    expect(second.projectMap.files.map((file) => file.path)).not.toContain(".project.md");
    expect(second.projectMap.files.map((file) => file.path)).not.toContain(".project-map.json");
    expect(second.projectMap.files.map((file) => file.path)).not.toContain(".project-map.md");
  });
});
