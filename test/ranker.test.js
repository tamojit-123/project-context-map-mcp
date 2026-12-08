import { describe, expect, test } from "@jest/globals";
import { findRelevantFiles } from "../src/ranker.js";

describe("findRelevantFiles", () => {
  test("ranks matches using task tokens, hotspots, and recent changes", () => {
    const projectMap = {
      files: [
        {
          path: "src/auth-service.js",
          module: "auth",
          role: "Business logic service",
          summary: "Handles login and session validation",
          tags: ["auth", "api"],
          related_to: ["src/auth-controller.js"]
        },
        {
          path: "src/payments.js",
          module: "payments",
          role: "Application or tooling source file",
          summary: "Charges cards",
          tags: ["payment"],
          related_to: []
        }
      ],
      modules: [{ name: "auth" }, { name: "payments" }, { name: "docs" }],
      hotspots: [{ path: "src/auth-service.js", count: 3 }],
      recent_changes: [
        {
          hash: "abc123",
          files: ["src/auth-service.js", "src/auth-controller.js"]
        },
        {
          hash: "def456",
          files: ["src/auth-service.js"]
        }
      ]
    };

    const result = findRelevantFiles("Fix login auth bug in the service", projectMap, 5);

    expect(result.tokens).toEqual(["login", "auth", "service"]);
    expect(result.matches[0]).toMatchObject({
      path: "src/auth-service.js",
      module: "auth"
    });
    expect(result.matches[0].score).toBeGreaterThan(0);
    expect(result.matches[0].reasons).toEqual(
      expect.arrayContaining(['matched "login"', 'matched "auth"', 'matched "service"', "recent hotspot x3", "changed recently x2"])
    );
    expect(result.avoidReading).toEqual(["payments", "docs"]);
    expect(result.confidence).toBeGreaterThan(0);
  });

  test("returns empty matches and zero confidence when nothing is relevant", () => {
    const result = findRelevantFiles(
      "Update dashboard styles",
      {
        files: [{ path: "src/api.js", module: "api", role: "API integration or boundary", summary: "", tags: [], related_to: [] }],
        modules: [{ name: "api" }],
        hotspots: [],
        recent_changes: []
      },
      3
    );

    expect(result.matches).toEqual([]);
    expect(result.confidence).toBe(0);
    expect(result.avoidReading).toEqual(["api"]);
  });

  test("does not match unrelated hotspots or recent changes when zero query tokens match", () => {
    const result = findRelevantFiles(
      "Update billing invoice export",
      {
        files: [
          {
            path: "src/auth.js",
            module: "auth",
            role: "Business logic service",
            summary: "Handles login",
            tags: ["auth"],
            related_to: []
          }
        ],
        modules: [{ name: "auth" }],
        hotspots: [{ path: "src/auth.js", count: 5 }],
        recent_changes: [{ hash: "abc123", files: ["src/auth.js"] }]
      },
      5
    );

    expect(result.matches).toEqual([]);
    expect(result.confidence).toBe(0);
  });

  test("ranks source code files above documentation and surfaces direct import neighbors", () => {
    const result = findRelevantFiles(
      "project context server",
      {
        files: [
          {
            path: "README.md",
            module: "root",
            role: "Project documentation",
            summary: "# Project Context Server",
            tags: [],
            related_to: [],
            dependencies: [],
            used_by: []
          },
          {
            path: "src/server.js",
            module: "src",
            role: "Application or tooling source file",
            summary: "Project context MCP server",
            tags: [],
            related_to: [],
            dependencies: ["src/ranker.js"],
            used_by: []
          },
          {
            path: "src/ranker.js",
            module: "src",
            role: "Application or tooling source file",
            summary: "Ranks relevant files",
            tags: [],
            related_to: [],
            dependencies: [],
            used_by: ["src/server.js"]
          }
        ],
        modules: [{ name: "src" }, { name: "root" }],
        hotspots: [],
        recent_changes: []
      },
      5
    );

    expect(result.matches[0].path).toBe("src/server.js");
    const rankerIndex = result.matches.findIndex((item) => item.path === "src/ranker.js");
    const readmeIndex = result.matches.findIndex((item) => item.path === "README.md");
    expect(rankerIndex).toBeGreaterThan(0);
    expect(result.matches[rankerIndex].reasons).toContain("imported by src/server.js");
    expect(readmeIndex).toBeGreaterThan(0);
    expect(result.matches[0].score).toBeGreaterThan(result.matches[readmeIndex].score);
  });
});
