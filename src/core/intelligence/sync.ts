import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { constants as fileFlags } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { z } from "zod";
import { kbRoot } from "../paths";

const maxSnapshot = 16 * 1024 * 1024;
const maxFile = 1024 * 1024;
const maxEntries = 12000;
const magic = Buffer.from("PKBINT1\0", "ascii");
const overhead = magic.length + 12 + 16;
const validPath = /^(?:memory\/[a-z0-9][a-z0-9-]{0,63}\/[a-f0-9]{64}|souls\/[a-z0-9]+(?:-[a-z0-9]+)*\/\d{16})\.md$/;
const snapshots = z.object({
  version: z.literal(1),
  files: z.array(z.tuple([z.string().max(130).regex(validPath), z.string().max(maxFile)])).max(maxEntries),
}).strict();
type Snapshot = Map<string, string>;
export interface IntelligenceRemote {
  get(): Promise<{ etag: string; body: Uint8Array } | null>;
  write(body: Uint8Array, expectedEtag: string | null): Promise<void>;
}

function parseKey(value: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) throw new Error("PKB_INTELLIGENCE_KEY must be a 32-byte base64url key.");
  const key = Buffer.from(value, "base64url");
  if (key.length !== 32 || key.toString("base64url") !== value) throw new Error("Invalid PKB_INTELLIGENCE_KEY encoding.");
  return key;
}

function encode(snapshot: Snapshot) {
  const files = [...snapshot.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const bytes = Buffer.from(JSON.stringify(snapshots.parse({ version: 1, files })), "utf8");
  if (bytes.length > maxSnapshot) throw new Error("Intelligence snapshot exceeds the 16 MiB limit.");
  return bytes;
}

function decode(bytes: Buffer): Snapshot {
  if (bytes.length > maxSnapshot) throw new Error("Intelligence snapshot exceeds the 16 MiB limit.");
  const contents = snapshots.parse(JSON.parse(bytes.toString("utf8")));
  const files = new Map(contents.files);
  if (files.size !== contents.files.length) throw new Error("Duplicate path in intelligence snapshot.");
  if (contents.files.some(([, body]) => Buffer.byteLength(body) > maxFile)) {
    throw new Error("Intelligence record exceeds the transfer limit.");
  }
  return files;
}

function seal(bytes: Buffer, key: Buffer, scope: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(scope, "utf8"));
  const payload = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([magic, iv, cipher.getAuthTag(), payload]);
}

function openEncrypted(input: Uint8Array, key: Buffer, scope: string) {
  const data = Buffer.from(input);
  if (data.length < overhead || data.length > maxSnapshot + overhead || !data.subarray(0, magic.length).equals(magic)) {
    throw new Error("Unsupported or oversized intelligence snapshot.");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(magic.length, magic.length + 12));
  decipher.setAAD(Buffer.from(scope, "utf8"));
  decipher.setAuthTag(data.subarray(magic.length + 12, overhead));
  try {
    return Buffer.concat([decipher.update(data.subarray(overhead)), decipher.final()]);
  } catch {
    throw new Error("Remote intelligence snapshot could not be authenticated. Check the key and bucket scope; nothing was written.");
  }
}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}
async function checkDir(directory: string, create = false) {
  if (create) {
    await fs.mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  }
  const stat = await fs.lstat(directory).catch((error: unknown) => {
    if (!missing(error)) throw error;
    return null;
  });
  if (!stat) return false;
  if (stat.isSymbolicLink() || !stat.isDirectory() || await fs.realpath(directory) !== directory) {
    throw new Error("Unsafe intelligence snapshot directory.");
  }
  return true;
}

async function readFile(file: string): Promise<string | undefined> {
  const fd = await fs.open(file, fileFlags.O_RDONLY | (fileFlags.O_NOFOLLOW ?? 0) | (fileFlags.O_NONBLOCK ?? 0)).catch((error: unknown) => {
    if (!missing(error)) throw error;
    return undefined;
  });
  if (!fd) return;
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size > maxFile) throw new Error("Unsafe intelligence snapshot file.");
    const contents = await fd.readFile();
    if (contents.length > maxFile) throw new Error("Intelligence file grew past the transfer limit.");
    // Preserve files losslessly instead of normalizing invalid UTF-8.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(contents);
  } finally {
    await fd.close();
  }
}

async function localSnapshot(store: string): Promise<Snapshot> {
  const all: Snapshot = new Map();
  let total = 0;
  if (!await checkDir(store)) return all;
  for (const area of ["memory", "souls"]) {
    const directory = path.join(store, area);
    if (!await checkDir(directory)) continue;
    for (const folder of await fs.readdir(directory, { withFileTypes: true })) {
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(folder.name)) continue;
      const sub = path.join(directory, folder.name);
      if (!await checkDir(sub)) continue;
      for (const file of await fs.readdir(sub, { withFileTypes: true })) {
        const relative = [area, folder.name, file.name].join("/");
        if (!validPath.test(relative)) continue;
        if (!file.isFile()) throw new Error("Unsafe intelligence snapshot file.");
        const body = await readFile(path.join(sub, file.name));
        if (body === undefined) continue;
        total += Buffer.byteLength(body);
        if (total > maxSnapshot || all.size >= maxEntries) throw new Error("Intelligence snapshot exceeds the transfer limit.");
        all.set(relative, body);
      }
    }
  }
  return all;
}

async function addLocal(store: string, add: Snapshot) {
  if (!add.size) return;
  await checkDir(store, true);
  for (const [relative, body] of add) {
    const [area, project, file] = relative.split("/");
    await checkDir(path.join(store, area), true);
    const directory = path.join(store, area, project);
    await checkDir(directory, true);
    const destination = path.join(directory, file);
    const temporary = path.join(directory, "." + randomUUID() + ".sync");
    try {
      await fs.writeFile(temporary, body, { flag: "wx", mode: 0o600 });
      await fs.link(temporary, destination).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
        if (await readFile(destination) !== body) {
          throw new Error("A local writer changed a synced path. No file was overwritten; inspect the conflicting revision.");
        }
      });
    } finally {
      await fs.unlink(temporary).catch((error: unknown) => { if (!missing(error)) throw error; });
    }
  }
}

export async function syncIntelligence(
  remote: IntelligenceRemote,
  options: { key: string; scope: string; dryRun?: boolean; root?: string },
) {
  const key = parseKey(options.key);
  const root = options.root ?? kbRoot();
  const resolved = await fs.realpath(root).catch((error: unknown) => {
    if (!missing(error)) throw error;
    return null;
  });
  if (!resolved) throw new Error("Create your local KB_ROOT directory before syncing.");
  const store = path.join(resolved, ".pkb-intelligence");
  const local = await localSnapshot(store);
  const previous = await remote.get();
  if (previous && !previous.etag) throw new Error("Remote sync requires an S3 object ETag.");
  const remoteFiles = previous ? decode(openEncrypted(previous.body, key, options.scope)) : new Map<string, string>();
  const uploads: Snapshot = new Map(), downloads: Snapshot = new Map();
  for (const [relative, body] of local) {
    if (!remoteFiles.has(relative)) uploads.set(relative, body);
    else if (remoteFiles.get(relative) !== body) {
      throw new Error("Intelligence sync conflict at " + relative + ". Neither copy was overwritten.");
    }
  }
  for (const [relative, body] of remoteFiles) if (!local.has(relative)) downloads.set(relative, body);
  const merged = encode(new Map([...remoteFiles, ...uploads]));
  if (!options.dryRun) {
    // Import only immutable additions. A remote CAS rejection can be retried
    // safely: local imports are idempotent and no record is deleted.
    await addLocal(store, downloads);
    if (uploads.size) await remote.write(seal(merged, key, options.scope), previous?.etag ?? null);
  }
  return { dryRun: Boolean(options.dryRun), uploaded: uploads.size, downloaded: downloads.size };
}

export async function syncConfiguredIntelligence(dryRun = false) {
  const bucket = process.env.PKB_INTELLIGENCE_S3_BUCKET;
  const id = process.env.PKB_INTELLIGENCE_SYNC_ID;
  const secret = process.env.PKB_INTELLIGENCE_KEY;
  if (!bucket || !id || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || !secret) {
    throw new Error("Set PKB_INTELLIGENCE_S3_BUCKET, PKB_INTELLIGENCE_SYNC_ID and PKB_INTELLIGENCE_KEY.");
  }
  const object = "_pkb-intelligence/" + id + ".pkbenc";
  if (bucket === process.env.KB_S3_BUCKET) {
    const prefix = (process.env.KB_S3_PREFIX ?? "kb/").replace(/\/?$/, "/");
    if (object.startsWith(prefix)) throw new Error("Use a separate bucket or a disjoint object prefix from ordinary note sync.");
  }
  const s3 = new S3Client({ region: process.env.AWS_REGION ?? "us-east-1" });
  const target = { Bucket: bucket, Key: object };
  try {
    const remote: IntelligenceRemote = {
      async get() {
        try {
          const result = await s3.send(new GetObjectCommand(target));
          if (!result.Body || !result.ETag || (result.ContentLength ?? 0) > maxSnapshot + overhead) {
            throw new Error("S3 returned an invalid intelligence snapshot.");
          }
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of result.Body as AsyncIterable<Uint8Array>) {
            size += chunk.length;
            if (size > maxSnapshot + overhead) throw new Error("S3 snapshot exceeds the transfer limit.");
            chunks.push(Buffer.from(chunk));
          }
          return { etag: result.ETag, body: Buffer.concat(chunks) };
        } catch (error) {
          if ((error as Error)?.name === "NoSuchKey") return null;
          throw error;
        }
      },
      async write(body, previous) {
        try {
          await s3.send(new PutObjectCommand({
            ...target, Body: body, ContentType: "application/octet-stream",
            ...(previous ? { IfMatch: previous } : { IfNoneMatch: "*" }),
          }));
        } catch (error) {
          const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
          if (status === 409 || status === 412) throw new Error("Another device updated this snapshot. Retry sync to reconcile.");
          throw error;
        }
      },
    };
    return await syncIntelligence(remote, { key: secret, scope: bucket + "/" + object, dryRun });
  } finally {
    s3.destroy();
  }
}
