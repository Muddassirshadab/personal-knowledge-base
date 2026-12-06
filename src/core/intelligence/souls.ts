import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, link, mkdir, open, readdir, realpath, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { kbRoot } from "../paths";

const slug = z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Expected a lowercase, hyphen-separated slug");
const soulDraft = z.object({
  id: slug,
  name: z.string().trim().min(1).max(120),
  instructions: z.string().max(64_000),
  projects: z.array(slug).transform((values) => [...new Set(values)]),
  parentId: slug.optional(),
}).strict();

export type SoulDraft = z.input<typeof soulDraft>;

export interface SoulRecord extends SoulDraft {
  revision: number;
  updatedAt: string;
}

export class SoulConflictError extends Error {
  constructor(readonly expectedRevision: number, readonly actualRevision: number) {
    super(`Soul revision conflict: expected ${expectedRevision}, found ${actualRevision}.`);
    this.name = "SoulConflictError";
  }
}

const soulMetadata = soulDraft.omit({ instructions: true }).extend({
  format: z.literal("pkb-soul-v1"),
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  updatedAt: z.string().datetime(),
});
const revisionPattern = /^(\d{16})\.md$/;
const expectedSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const documentLimit = 1_048_576;

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === code;
}

async function checkedDirectory(path: string, create: boolean): Promise<string | null> {
  if (create) {
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
    }
  }

  try {
    const stat = await lstat(path);
    if (stat.isSymbolicLink() || !stat.isDirectory() || await realpath(path) !== path) {
      throw new Error("Unsafe Soul store directory: expected a regular directory with no symlinks.");
    }
    return path;
  } catch (error) {
    if (!create && hasCode(error, "ENOENT")) return null;
    throw error;
  }
}

async function soulStore(create = false): Promise<string | null> {
  const configured = kbRoot();
  if (create) await mkdir(configured, { recursive: true });
  let root: string;
  try {
    root = await realpath(configured);
  } catch (error) {
    if (!create && hasCode(error, "ENOENT")) return null;
    throw error;
  }
  const intelligence = await checkedDirectory(join(root, ".pkb-intelligence"), create);
  return intelligence && checkedDirectory(join(intelligence, "souls"), create);
}

function filename(revision: number): string {
  return String(revision).padStart(16, "0") + ".md";
}

function encode(record: SoulRecord): string {
  const { instructions, ...metadata } = record;
  // JSON flow notation is valid YAML frontmatter. Parse only this strict format,
  // not gray-matter custom-language headers, so imports never evaluate code.
  const result = `---\n${JSON.stringify({ format: "pkb-soul-v1", ...metadata })}\n---\n${instructions}`;
  if (Buffer.byteLength(result) > documentLimit) throw new Error("Soul document is too large.");
  return result;
}

function decode(raw: string): SoulRecord {
  if (Buffer.byteLength(raw) > documentLimit) throw new Error("Soul document is too large.");
  const match = /^---\r?\n([^\r\n]+)\r?\n---\r?\n/.exec(raw);
  if (!match) throw new Error("Expected exported PKB Soul Markdown.");
  const { format: _format, ...meta } = soulMetadata.parse(JSON.parse(match[1]));
  const instructions = soulDraft.shape.instructions.parse(raw.slice(match[0].length));
  return { ...meta, instructions };
}

async function versions(directory: string): Promise<number[]> {
  return (await readdir(directory))
    .map((name) => revisionPattern.exec(name)?.[1])
    .map(Number)
    .filter((revision) => Number.isSafeInteger(revision) && revision > 0)
    .sort((a, b) => a - b);
}

async function readRevision(directory: string, id: string, revision: number): Promise<SoulRecord> {
  const path = join(directory, filename(revision));
  const stat = await lstat(path);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("Unsafe Soul revision file.");
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > documentLimit) throw new Error("Invalid Soul revision file.");
    const record = decode(await handle.readFile("utf8"));
    if (record.id !== id || record.revision !== revision) throw new Error("Soul revision does not match its path.");
    return record;
  } finally {
    await handle.close();
  }
}

async function current(store: string, id: string): Promise<SoulRecord | null> {
  const directory = await checkedDirectory(join(store, id), false);
  if (!directory) return null;
  const revision = (await versions(directory)).at(-1);
  return revision === undefined ? null : readRevision(directory, id, revision);
}

export async function getSoul(id: string): Promise<SoulRecord | null> {
  const safeId = slug.parse(id);
  const store = await soulStore();
  return store ? current(store, safeId) : null;
}

async function readBatches<Input, Output>(inputs: Input[], read: (input: Input) => Promise<Output>): Promise<Output[]> {
  const results: Output[] = [];
  for (let offset = 0; offset < inputs.length; offset += 32) {
    results.push(...await Promise.all(inputs.slice(offset, offset + 32).map(read)));
  }
  return results;
}

export async function listSouls(): Promise<SoulRecord[]> {
  const store = await soulStore();
  if (!store) return [];
  const ids = (await readdir(store, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && slug.safeParse(entry.name).success)
    .map((entry) => entry.name)
    .sort();
  const records = await readBatches(ids, (id) => current(store, id));
  return records.filter((record): record is SoulRecord => record !== null);
}

export async function listSoulRevisions(id: string): Promise<SoulRecord[]> {
  const safeId = slug.parse(id);
  const store = await soulStore();
  if (!store) return [];
  const directory = await checkedDirectory(join(store, safeId), false);
  if (!directory) return [];
  return readBatches(await versions(directory), (revision) => readRevision(directory, safeId, revision));
}

async function ancestors(store: string, subject: SoulDraft): Promise<SoulRecord[]> {
  const visited = new Set([subject.id]);
  const chain: SoulRecord[] = [];
  for (let id = subject.parentId; id !== undefined;) {
    if (visited.has(id)) throw new Error(`Soul inheritance cycle at "${id}".`);
    visited.add(id);
    const parent = await current(store, id);
    if (!parent) throw new Error(`Parent Soul "${id}" not found.`);
    chain.push(parent);
    id = parent.parentId;
  }
  return chain;
}

export async function resolveSoul(id: string): Promise<SoulRecord> {
  const safeId = slug.parse(id);
  const store = await soulStore();
  const record = store && await current(store, safeId);
  if (!store || !record) throw new Error(`Soul "${safeId}" not found.`);

  const chain = await ancestors(store, record);
  let projects = record.projects;
  for (const parent of chain) {
    const allowed = new Set(parent.projects);
    projects = projects.filter((project) => allowed.has(project));
  }
  const instructions = [...chain.reverse(), record].map((soul) => soul.instructions).filter(Boolean).join("\n\n");
  return { ...record, projects, instructions };
}

async function takeWriteLock(store: string): Promise<() => Promise<void>> {
  // Store-wide lock avoids cross-record races where two edits introduce a
  // cycle. A lock left after a crash must be removed only once no writer runs.
  const path = join(store, ".write-lock");
  const deadline = performance.now() + 2_000;
  for (;;) {
    try {
      await mkdir(path, { mode: 0o700 });
      return () => rmdir(path);
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
      await checkedDirectory(path, false);
      if (performance.now() >= deadline) throw new Error("Soul store is busy; check for an interrupted writer.");
      await sleep(25);
    }
  }
}

export async function saveSoul(draft: SoulDraft, expectedRevision: number): Promise<SoulRecord> {
  const input = soulDraft.parse(draft);
  expectedSchema.parse(expectedRevision);
  const store = (await soulStore(true))!;
  const release = await takeWriteLock(store);
  try {
    const latest = await current(store, input.id);
    const actualRevision = latest?.revision ?? 0;
    if (actualRevision !== expectedRevision) throw new SoulConflictError(expectedRevision, actualRevision);
    await ancestors(store, input);

    const revision = soulMetadata.shape.revision.parse(actualRevision + 1);
    const record = { ...input, revision, updatedAt: new Date().toISOString() };
    const content = encode(record);
    const directory = (await checkedDirectory(join(store, input.id), true))!;
    const temporary = join(directory, `.${randomUUID()}.tmp`);
    const final = join(directory, filename(record.revision));
    const handle = await open(temporary, "wx", 0o600);
    try {
      try {
        await handle.writeFile(content, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      // A same-directory hard link publishes the complete file atomically,
      // without overwriting an existing or previously committed revision.
      await link(temporary, final);
    } finally {
      await unlink(temporary);
    }
    return record;
  } finally {
    await release();
  }
}

export async function cloneSoul(sourceId: string, newId: string, name?: string): Promise<SoulRecord> {
  const newSlug = slug.parse(newId);
  const source = await getSoul(sourceId);
  if (!source) throw new Error("Source Soul not found.");
  const { revision: _revision, updatedAt: _updatedAt, ...draft } = source;
  return saveSoul({ ...draft, id: newSlug, name: name ?? draft.name }, 0);
}

export async function exportSoul(id: string): Promise<string> {
  const record = await getSoul(id);
  if (!record) throw new Error("Soul not found.");
  return encode(record);
}

export async function importSoul(markdown: string, expectedRevision = 0): Promise<SoulRecord> {
  const { revision: _revision, updatedAt: _updatedAt, ...draft } = decode(markdown);
  return saveSoul(draft, expectedRevision);
}
