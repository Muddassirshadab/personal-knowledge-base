import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { kbRoot } from "../paths";

export const projectId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "Use a project slug (lowercase letters, digits, hyphens).");
export const memoryKind = z.enum(["memory", "decision", "correction", "workflow", "handoff"]);
export const memorySource = z.enum(["manual", "claude", "codex", "opencode", "mcp", "consolidator"]);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const text = (max: number) => z.string().trim().min(1).max(max);
const inputSchema = z.object({
  project: projectId, kind: memoryKind, title: text(180), body: text(6400),
  source: memorySource.default("manual"),
  tags: z.array(text(40)).max(12).default([]),
  evidence: z.array(text(240)).max(8).default([]),
  importance: z.number().int().min(1).max(5).default(3),
  sessionId: text(160).optional(),
});
const recordSchema = inputSchema.extend({
  format: z.literal("pkb-memory-v1"), id: digest, createdAt: z.string().datetime(), status: z.enum(["draft", "reviewed"]),
  supersedes: digest.optional(),
});
export type MemoryInput = z.input<typeof inputSchema>;
export type MemoryRecord = z.infer<typeof recordSchema>;
type Embedder = (value: string) => Promise<Float32Array>;
type ContextOptions = {
  query?: string; limit?: number; maxChars?: number; reviewedOnly?: boolean; includeFullBodies?: boolean;
  semantic?: boolean; embedder?: Embedder; excludeConsolidated?: boolean;
};

const WORKSPACE = ".pkb-intelligence";

/** Refuse common recognizable secret forms; never rely on this to catch every secret. */
function containsLikelySecret(value: string) {
  return /-----BEGIN [^-\n]*PRIVATE KEY-----|\b(?:sk-(?:proj-)?|gh[pousr]_|github_pat_|xox[baprs]-|akia)[A-Za-z0-9_-]{12,}|\b(?:bearer\s+|(?:password|token|api[_-]?key|secret)\s*[:=]\s*["']?)[A-Za-z0-9_./+~=-]{12,}/i.test(value);
}

function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

/** The configured root can be a user-chosen symlink, but managed child directories cannot. */
async function memoryDir(parts: string[], create: boolean) {
  let directory = await fs.realpath(kbRoot()).catch((error: unknown) => {
    if (!isMissing(error)) throw error;
    return null;
  });
  if (!directory) {
    if (!create) return null;
    await fs.mkdir(kbRoot(), { recursive: true, mode: 0o700 });
    directory = await fs.realpath(kbRoot());
  }
  for (const part of [WORKSPACE, "memory", ...parts]) {
    directory = path.join(directory, part);
    if (create) {
      await fs.mkdir(directory, { mode: 0o700 }).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      });
    }
    const stat = await fs.lstat(directory).catch((error: unknown) => {
      if (!isMissing(error)) throw error;
      return null;
    });
    if (!stat) return null;
    if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(directory) !== directory) throw new Error("Invalid intelligence storage directory.");
  }
  return directory;
}

async function readRecord(directory: string, project: string, id: string) {
  const target = path.join(directory, digest.parse(id) + ".md");
  const file = await fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch((error: unknown) => {
    if (!isMissing(error)) throw error;
    return null;
  });
  if (!file) return null;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 60_000) throw new Error("Invalid intelligence record.");
    const raw = await file.readFile("utf8");
    // JSON flow notation is valid YAML frontmatter. Never execute custom
    // frontmatter engines on records imported or edited outside PKB.
    const header = /^---\r?\n([^\r\n]+)\r?\n---\r?\n/.exec(raw);
    if (!header) throw new Error("Invalid PKB memory frontmatter.");
    const record = recordSchema.parse({ ...JSON.parse(header[1]), body: raw.slice(header[0].length) });
    if (record.project !== project || record.id !== id) throw new Error("Intelligence record scope mismatch.");
    return record;
  } finally {
    await file.close();
  }
}

async function writeRecord(record: MemoryRecord): Promise<MemoryRecord> {
  const directory = await memoryDir([record.project], true);
  if (!directory) throw new Error("Could not create intelligence storage.");
  const { body, ...metadata } = record;
  const temporary = path.join(directory, "." + randomUUID() + ".tmp");
  try {
    const file = await fs.open(temporary, "wx", 0o600);
    try {
      await file.writeFile("---\n" + JSON.stringify(metadata) + "\n---\n" + body + "\n", "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      await fs.link(temporary, path.join(directory, record.id + ".md"));
      return record;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
      const existing = await readRecord(directory, record.project, record.id);
      if (!existing) throw error;
      return existing;
    }
  } finally {
    await fs.unlink(temporary).catch((error: unknown) => { if (!isMissing(error)) throw error; });
  }
}

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export async function remember(input: MemoryInput) {
  const data = inputSchema.parse(input);
  if (containsLikelySecret([data.title, data.body, ...data.tags, ...data.evidence].join("\n"))) {
    throw new Error("Likely credential detected. Remove it before recording memory.");
  }
  const normalized = data.body.replace(/\s+/g, " ").trim();
  return writeRecord({
    ...data, format: "pkb-memory-v1",
    id: hash([data.project, data.kind, data.source, data.sessionId ?? "", normalized]),
    status: data.source === "manual" ? "reviewed" : "draft",
    createdAt: new Date().toISOString(),
  });
}

export async function reviewMemory(project: string, id: string) {
  project = projectId.parse(project);
  id = digest.parse(id);
  const directory = await memoryDir([project], false);
  const record = directory ? await readRecord(directory, project, id) : null;
  if (!record) throw new Error("Memory does not exist in this project.");
  if (record.status === "reviewed") return record;
  return writeRecord({
    ...record, id: hash(["review", project, id]), supersedes: id,
    status: "reviewed", createdAt: new Date().toISOString(),
  });
}

export async function listProjects() {
  const directory = await memoryDir([], false);
  if (!directory) return [];
  return (await fs.readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && projectId.safeParse(entry.name).success)
    .map((entry) => entry.name).sort();
}

function words(value: string) {
  return Array.from(new Set(value.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu) ?? []));
}

export async function getProjectContext(project: string, options: ContextOptions = {}) {
  project = projectId.parse(project);
  const limit = z.number().int().min(1).max(40).parse(options.limit ?? 8);
  const maxChars = z.number().int().min(256).max(16000).parse(options.maxChars ?? 4000);
  const query = z.string().max(500).parse(options.query ?? "");
  const directory = await memoryDir([project], false);
  if (!directory) return { project, summary: "", items: [] as MemoryRecord[], searchMode: "lexical" as const };
  const filenames = (await fs.readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && /^[a-f0-9]{64}\.md$/.test(entry.name));
  const records: MemoryRecord[] = [];
  for (const entry of filenames) {
    const record = await readRecord(directory, project, entry.name.slice(0, -3));
    if (record) records.push(record);
  }
  const superseded = new Set(records.flatMap(({ supersedes }) => supersedes ? [supersedes] : []));
  const terms = words(query);
  const now = Date.now();
  const ranked = records
    .filter((record) => !superseded.has(record.id) && (!options.reviewedOnly || record.status === "reviewed") &&
      (!options.excludeConsolidated || record.source !== "consolidator"))
    .map((record) => {
      const title = new Set(words([record.title, ...record.tags].join(" ")));
      const body = new Set(words(record.body));
      const relevance = terms.reduce((score, term) => score + (title.has(term) ? 3 : body.has(term) ? 1 : 0), 0);
      const ageDays = Math.max(0, now - Date.parse(record.createdAt)) / 86_400_000;
      return { record, relevance, score: relevance * 20 + record.importance + (record.kind === "handoff" ? 3 : 0) + 4 / (1 + ageDays / 20) };
    }).sort(rankByScore);
  let searchMode: "lexical" | "hybrid" | "lexical-fallback" = "lexical";
  let selected = ranked.filter(({ relevance }) => !terms.length || relevance > 0);
  if (options.semantic && terms.length && ranked.length) {
    if (process.env.KB_SEMANTIC === "off" && !options.embedder) searchMode = "lexical-fallback";
    else {
      try {
        const embed = options.embedder ?? (await import("../embeddings")).embedText;
        const vector = await embed(query);
        if (!vector.length) throw new Error("Invalid semantic vector.");
        const semantic = [];
        // Rank at most 24 candidates. No network inference, persistent vectors,
        // or unbounded model calls when selecting a small context window.
        for (const candidate of ranked.slice(0, 24)) {
          const { record, relevance, score } = candidate;
          const document = await embed([record.title, ...record.tags, record.body.slice(0, 1400)].join("\n"));
          const confidence = similarity(vector, document);
          if (confidence >= 0.24 || relevance > 0) {
            semantic.push({ ...candidate, score: score - relevance * 17 + Math.max(confidence, 0) * 35 });
          }
        }
        const handled = new Set(semantic.map(({ record }) => record.id));
        selected = [...semantic.sort(rankByScore), ...selected.filter(({ record }) => !handled.has(record.id))];
        searchMode = "hybrid";
      } catch {
        searchMode = "lexical-fallback";
      }
    }
  }
  const items: MemoryRecord[] = [];
  const blocks: string[] = [];
  let remaining = maxChars;
  for (const { record } of selected) {
    if (items.length >= limit || remaining < 96) break;
    const label = "[" + record.status + " / " + record.kind + " / " + record.source + "] " + record.title + "\n";
    if (label.length + 28 > remaining) continue;
    const available = Math.min(remaining - label.length - 2, 1000);
    const body = record.body.length <= available ? record.body : record.body.slice(0, available - 1) + "…";
    items.push(options.includeFullBodies ? record : { ...record, body });
    const section = label + body;
    remaining -= section.length + 2;
    blocks.push(section);
  }
  return { project, summary: blocks.join("\n\n"), items, searchMode };
}

function rankByScore(a: { score: number; record: MemoryRecord }, b: { score: number; record: MemoryRecord }) {
  return b.score - a.score || b.record.createdAt.localeCompare(a.record.createdAt) || a.record.id.localeCompare(b.record.id);
}

function similarity(a: Float32Array, b: Float32Array) {
  if (a.length !== b.length) throw new Error("Mismatched semantic vectors.");
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; aa += a[i] ** 2; bb += b[i] ** 2; }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0;
}

export async function consolidateMemory(project: string, save = false) {
  const context = await getProjectContext(project, { reviewedOnly: true, maxChars: 5500, limit: 8, excludeConsolidated: true });
  if (context.items.length < 2) throw new Error("Review at least two source memories before consolidating.");
  const body = "Extractive consolidation proposal. Verify facts against the linked source IDs. Originals are retained.\n\n" + context.summary;
  const evidence = context.items.map(({ id }) => "memory:" + id);
  const draft = save ? await remember({
    project: context.project, title: "Project memory consolidation", body, kind: "memory",
    source: "consolidator", tags: ["consolidation"], evidence,
  }) : null;
  return { body, evidence, draft };
}
