import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { syncIntelligence, type IntelligenceRemote } from "../../src/core/intelligence/sync";

async function roots(t: TestContext) {
  const parent = await mkdtemp(path.join(tmpdir(), "pkb-sync-fixture-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const left = path.join(parent, "device-a"), right = path.join(parent, "device-b");
  await Promise.all([mkdir(left), mkdir(right)]);
  return { left, right, key: randomBytes(32).toString("base64url"), scope: "fixture-bucket/project-one" };
}

const rel = "memory/atlas/" + "a".repeat(64) + ".md";
const other = "souls/developer/0000000000000001.md";
const absolute = (root: string, file: string) => path.join(root, ".pkb-intelligence", file);
async function put(root: string, file: string, body: string) {
  const absolutePath = absolute(root, file);
  await mkdir(path.dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, body);
}

function remoteFixture() {
  let current: Awaited<ReturnType<IntelligenceRemote["get"]>> = null;
  let serial = 0;
  const inputs: Array<string | null> = [];
  const target: IntelligenceRemote = {
    async get() { return current; },
    async write(body, etag) {
      inputs.push(etag);
      if ((current?.etag ?? null) !== etag) throw new Error("Remote object changed.");
      current = { body: Buffer.from(body), etag: '"etag-' + ++serial + '"' };
    },
  };
  return { target, inputs, replace: (body: Uint8Array) => { current = { body, etag: '"tampered"' }; } };
}

test("encrypts, previews without writes, merges two devices and uses conditional tags", async (t) => {
  const { left, right, key, scope } = await roots(t);
  const { target, inputs } = remoteFixture();
  await put(left, rel, "A private project decision");
  await put(right, other, "A private Soul");
  assert.deepEqual(await syncIntelligence(target, { key, scope, root: left, dryRun: true }),
    { dryRun: true, uploaded: 1, downloaded: 0 });
  assert.equal(await target.get(), null);

  await syncIntelligence(target, { key, scope, root: left });
  const cloud = await target.get();
  assert.ok(cloud && !Buffer.from(cloud.body).includes("A private project decision"));
  assert.deepEqual(await syncIntelligence(target, { key, scope, root: right }),
    { dryRun: false, uploaded: 1, downloaded: 1 });
  assert.equal(await readFile(absolute(right, rel), "utf8"), "A private project decision");
  assert.deepEqual(await syncIntelligence(target, { key, scope, root: left }),
    { dryRun: false, uploaded: 0, downloaded: 1 });
  assert.equal(await readFile(absolute(left, other), "utf8"), "A private Soul");
  assert.deepEqual(inputs, [null, '"etag-1"']);
});

test("rejects wrong keys, different namespaces and tampering before writing", async (t) => {
  const { left, right, key, scope } = await roots(t);
  const { target, replace } = remoteFixture();
  await put(left, rel, "Original");
  await syncIntelligence(target, { key, scope, root: left });
  await assert.rejects(syncIntelligence(target, { key: randomBytes(32).toString("base64url"), scope, root: right }), /authenticated/);
  await assert.rejects(syncIntelligence(target, { key, scope: scope + "-other", root: right }), /authenticated/);
  const corrupt = Buffer.from((await target.get())!.body);
  corrupt[corrupt.length - 1] ^= 1;
  replace(corrupt);
  await assert.rejects(syncIntelligence(target, { key, scope, root: right }), /authenticated/);
  await assert.rejects(readFile(absolute(right, rel)), { code: "ENOENT" });
});

test("detects colliding revisions and refuses symlink storage", async (t) => {
  const { left, right, key, scope } = await roots(t);
  const { target, inputs } = remoteFixture();
  await put(left, other, "Version on A");
  await put(right, other, "Version on B");
  await syncIntelligence(target, { key, scope, root: left });
  await assert.rejects(syncIntelligence(target, { key, scope, root: right }), /conflict/);
  assert.equal(await readFile(absolute(right, other), "utf8"), "Version on B");
  assert.deepEqual(inputs, [null]);
  await mkdir(path.join(left, "external"));
  await symlink(path.join(left, "external"), absolute(left, "memory"), "junction");
  await assert.rejects(syncIntelligence(target, { key, scope, root: left }), /Unsafe intelligence/);
});
