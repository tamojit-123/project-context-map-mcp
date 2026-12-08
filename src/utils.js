import fs from "node:fs";
import path from "node:path";

export const MAP_JSON_FILE = ".project-map.json";
export const MAP_MD_FILE = ".project-map.md";
export const PROJECT_MD_FILE = ".project.md";

const GENERATED_MAP_FILES = new Set([MAP_JSON_FILE, MAP_MD_FILE, PROJECT_MD_FILE]);

const IGNORED_DIRS = new Set([
  ".git",
  ".idea",
  ".next",
  ".turbo",
  ".vscode",
  "coverage",
  "dist",
  "build",
  "node_modules",
  "target",
  "__pycache__",
  ".venv",
  "venv"
]);

const TEXT_EXTENSIONS = new Set([
  ".cjs",
  ".conf",
  ".css",
  ".env",
  ".html",
  ".java",
  ".js",
  ".json",
  ".jsx",
  ".kt",
  ".md",
  ".mjs",
  ".properties",
  ".py",
  ".rb",
  ".sql",
  ".sh",
  ".ts",
  ".tsx",
  ".txt",
  ".xml",
  ".yaml",
  ".yml"
]);

export function resolveProjectRoot(projectRoot) {
  return path.resolve(projectRoot || process.env.PROJECT_ROOT || process.cwd());
}

export function pathExists(targetPath) {
  return fs.existsSync(targetPath);
}

export function readJsonIfExists(filePath) {
  if (!pathExists(filePath)) {
    return null;
  }

  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function atomicWriteFileSync(filePath, content) {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const tempPath = path.join(dir, `.${base}.${process.pid}.${Date.now()}.tmp`);

  try {
    fs.writeFileSync(tempPath, content, "utf8");
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    try {
      if (fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      }
    } catch {
      // Ignore temp cleanup failure
    }
    throw error;
  }
}

export function writeJson(filePath, value) {
  atomicWriteFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

export function writeText(filePath, value) {
  atomicWriteFileSync(filePath, `${value}\n`);
}

export function readTextIfExists(filePath) {
  if (!pathExists(filePath)) {
    return null;
  }

  return fs.readFileSync(filePath, "utf8");
}

export function toPosixPath(value) {
  return value.split(path.sep).join("/");
}

export function relativeProjectPath(projectRoot, targetPath) {
  return toPosixPath(path.relative(projectRoot, targetPath));
}

function resolveNearestRealPath(targetPath) {
  let current = path.resolve(targetPath);
  const missing = [];

  while (true) {
    try {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) {
        try {
          const real = fs.realpathSync(current);
          return path.join(real, ...missing.reverse());
        } catch {
          const linkTarget = fs.readlinkSync(current);
          const resolvedTarget = path.resolve(path.dirname(current), linkTarget);
          return resolveNearestRealPath(path.join(resolvedTarget, ...missing.reverse()));
        }
      }

      const real = fs.realpathSync(current);
      return path.join(real, ...missing.reverse());
    } catch (error) {
      if (error?.code !== "ENOENT") {
        throw error;
      }

      const parent = path.dirname(current);
      if (parent === current) {
        return path.resolve(targetPath);
      }

      missing.push(path.basename(current));
      current = parent;
    }
  }
}

export function isPathInsideProject(projectRoot, targetPath) {
  const resolvedRoot = path.resolve(projectRoot);
  const resolvedTarget = path.resolve(targetPath);
  const relativePath = path.relative(resolvedRoot, resolvedTarget);

  if (relativePath !== "" && (relativePath.startsWith("..") || path.isAbsolute(relativePath))) {
    return false;
  }

  if (!fs.existsSync(resolvedRoot)) {
    return true;
  }

  const realRoot = fs.realpathSync(resolvedRoot);
  const realTarget = resolveNearestRealPath(resolvedTarget);
  const realRelative = path.relative(realRoot, realTarget);

  return realRelative === "" || (!realRelative.startsWith("..") && !path.isAbsolute(realRelative));
}

export function shouldIgnoreDirectory(dirname) {
  return IGNORED_DIRS.has(dirname);
}

export function isTextLikeFile(filePath) {
  return TEXT_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export function walkProjectFiles(projectRoot) {
  const files = [];
  const queue = [projectRoot];

  while (queue.length > 0) {
    const current = queue.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const absolutePath = path.join(current, entry.name);

      if (entry.isDirectory()) {
        if (!shouldIgnoreDirectory(entry.name)) {
          queue.push(absolutePath);
        }
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      if (current === projectRoot && GENERATED_MAP_FILES.has(entry.name)) {
        continue;
      }

      files.push(absolutePath);
    }
  }

  return files.sort((left, right) => left.localeCompare(right));
}

export function readTextCapped(filePath, maxBytes = 1024 * 1024) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) {
      return "";
    }

    const bytesToRead = Math.min(stat.size, maxBytes);
    const fd = fs.openSync(filePath, "r");
    try {
      const buffer = Buffer.allocUnsafe(bytesToRead);
      const bytesRead = fs.readSync(fd, buffer, 0, bytesToRead, 0);
      return buffer.subarray(0, bytesRead).toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}

export function firstNonEmptyLineFromText(content) {
  if (!content) {
    return "";
  }

  const line = content
    .split(/\r?\n/u)
    .map((value) => value.trim())
    .find(Boolean);

  return line || "";
}

export function firstNonEmptyLine(filePath) {
  if (!isTextLikeFile(filePath)) {
    return "";
  }

  return firstNonEmptyLineFromText(readTextCapped(filePath, 64 * 1024));
}

export function tokenize(text) {
  return (text || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((token) => token.length > 2);
}
