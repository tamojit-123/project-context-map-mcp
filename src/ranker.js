import path from "node:path";
import { tokenize } from "./utils.js";

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "into",
  "your",
  "have",
  "will",
  "need",
  "make",
  "change",
  "changes",
  "file",
  "files",
  "bug",
  "fix"
]);

const CODE_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".py",
  ".java",
  ".kt",
  ".rb",
  ".go",
  ".rs"
]);

const GENERATED_MAP_FILES = new Set([".project.md", ".project-map.md", ".project-map.json"]);

function scoreTokenMatch(haystack, token, points) {
  return haystack.includes(token) ? points : 0;
}

function classifyFileKind(file) {
  const pathLower = (file.path || "").toLowerCase();
  const baseName = path.posix.basename(pathLower);
  const ext = path.posix.extname(pathLower);
  const roleLower = (file.role || "").toLowerCase();

  if (GENERATED_MAP_FILES.has(baseName)) {
    return "generated";
  }

  if (ext === ".md" || roleLower.includes("documentation")) {
    return "doc";
  }

  if (CODE_EXTENSIONS.has(ext)) {
    return "code";
  }

  return "other";
}

function addNeighborBoost(neighborBoosts, neighborPath, boost, reason) {
  if (!neighborPath || boost <= 0) {
    return;
  }

  const current = neighborBoosts.get(neighborPath) || { score: 0, reasons: [] };
  current.score = Math.min(10, current.score + boost);
  current.reasons.push(reason);
  neighborBoosts.set(neighborPath, current);
}

/**
 * Rank repository files relevant to a natural-language task using token matches,
 * source-vs-doc weighting, git hotspots (only on token matches), and import neighbors.
 */
export function findRelevantFiles(task, projectMap, limit = 8) {
  const rawTokens = tokenize(task).filter((token) => !STOP_WORDS.has(token));
  const tokenSet = [...new Set(rawTokens)];
  const hotspotMap = new Map((projectMap.hotspots || []).map((item) => [item.path, item.count]));
  const recentChangeMap = new Map();

  for (const commit of projectMap.recent_changes || []) {
    for (const filePath of commit.files || []) {
      recentChangeMap.set(filePath, (recentChangeMap.get(filePath) || 0) + 1);
    }
  }

  const files = projectMap.files || [];
  const fileByPath = new Map(files.map((file) => [file.path, file]));
  const directCandidates = [];

  for (const file of files) {
    let tokenScore = 0;
    let matchedTokenCount = 0;
    const reasons = [];
    const pathLower = (file.path || "").toLowerCase();
    const roleLower = (file.role || "").toLowerCase();
    const summaryLower = (file.summary || "").toLowerCase();
    const tagsLower = (file.tags || []).join(" ").toLowerCase();
    const moduleLower = (file.module || "").toLowerCase();
    const relatedLower = (file.related_to || []).join(" ").toLowerCase();

    for (const token of tokenSet) {
      const score =
        scoreTokenMatch(pathLower, token, 12) +
        scoreTokenMatch(roleLower, token, 7) +
        scoreTokenMatch(summaryLower, token, 6) +
        scoreTokenMatch(tagsLower, token, 5) +
        scoreTokenMatch(moduleLower, token, 5) +
        scoreTokenMatch(relatedLower, token, 3);

      if (score > 0) {
        tokenScore += score;
        matchedTokenCount += 1;
        reasons.push(`matched "${token}"`);
      }
    }

    if (matchedTokenCount === 0) {
      continue;
    }

    let score = tokenScore;
    const hotspotScore = hotspotMap.get(file.path) || 0;
    if (hotspotScore > 0) {
      score += Math.min(hotspotScore * 2, 10);
      reasons.push(`recent hotspot x${hotspotScore}`);
    }

    const recentScore = recentChangeMap.get(file.path) || 0;
    if (recentScore > 0) {
      score += Math.min(recentScore * 2, 8);
      reasons.push(`changed recently x${recentScore}`);
    }

    const kind = classifyFileKind(file);
    if (kind === "code") {
      score += 4;
    } else if (kind === "doc") {
      score = Math.max(1, Math.round(score * 0.45));
    } else if (kind === "generated") {
      score = Math.max(1, Math.round(score * 0.25));
    }

    directCandidates.push({
      file,
      score,
      reasons
    });
  }

  directCandidates.sort(
    (left, right) => right.score - left.score || left.file.path.localeCompare(right.file.path)
  );

  const neighborBoosts = new Map();
  for (const candidate of directCandidates.slice(0, Math.min(limit, 5))) {
    const kind = classifyFileKind(candidate.file);
    if (kind === "generated") {
      continue;
    }

    const boost = Math.min(6, Math.max(2, Math.round(candidate.score * 0.2)));
    for (const depPath of candidate.file.dependencies || []) {
      if (depPath !== candidate.file.path && fileByPath.has(depPath)) {
        addNeighborBoost(neighborBoosts, depPath, boost, `imported by ${candidate.file.path}`);
      }
    }
    for (const dependentPath of candidate.file.used_by || []) {
      if (dependentPath !== candidate.file.path && fileByPath.has(dependentPath)) {
        addNeighborBoost(neighborBoosts, dependentPath, boost, `imports ${candidate.file.path}`);
      }
    }
  }

  const combined = new Map();
  for (const candidate of directCandidates) {
    combined.set(candidate.file.path, {
      path: candidate.file.path,
      module: candidate.file.module,
      role: candidate.file.role,
      score: candidate.score,
      lastChangedReason: candidate.file.last_changed_reason || "",
      reasons: [...candidate.reasons]
    });
  }

  for (const [neighborPath, boostInfo] of neighborBoosts.entries()) {
    const file = fileByPath.get(neighborPath);
    if (!file || classifyFileKind(file) === "generated") {
      continue;
    }

    if (combined.has(neighborPath)) {
      const existing = combined.get(neighborPath);
      existing.score += boostInfo.score;
      existing.reasons.push(...boostInfo.reasons);
    } else {
      combined.set(neighborPath, {
        path: file.path,
        module: file.module,
        role: file.role,
        score: boostInfo.score,
        lastChangedReason: file.last_changed_reason || "",
        reasons: [...boostInfo.reasons]
      });
    }
  }

  const ranked = [...combined.values()]
    .map((item) => ({
      ...item,
      reasons: [...new Set(item.reasons)]
    }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.path.localeCompare(right.path))
    .slice(0, limit);

  const maxScore = ranked[0]?.score || 0;
  const confidence = maxScore === 0 ? 0 : Math.min(100, Math.round((maxScore / 35) * 100));
  const matchedModules = new Set(ranked.map((item) => item.module).filter(Boolean));
  const avoidReading = (projectMap.modules || [])
    .filter((module) => !matchedModules.has(module.name))
    .slice(0, 5)
    .map((module) => module.name);

  return {
    task,
    tokens: tokenSet,
    confidence,
    matches: ranked,
    avoidReading
  };
}
