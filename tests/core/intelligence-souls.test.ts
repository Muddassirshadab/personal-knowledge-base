import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  cloneSoul, exportSoul, getSoul, importSoul, listSoulRevisions,
  listSouls, resolveSoul, saveSoul, SoulConflictError, type SoulDraft,
} from "@/core/intelligence/souls";

function draft(id: string, overrides: Partial<SoulDraft> = {}): SoulDraft {
  return { id, name: id, instructions: `# ${id}`, projects: [], ...overrides };
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "pkb-souls-"));
  const previous = process.env.KB_ROOT;
  process.env.KB_ROOT = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.KB_ROOT;
    else process.env.KB_ROOT = previous;
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

test("creates append-only revisions, rejects stale saves, and preserves exact Markdown", async (t) => {
  const root = await fixture(t);
  assert.deepEqual(await listSouls(), []);
  assert.equal(await getSoul("developer"), null);
  const input = draft("developer", { instructions: "\n# Team playbook\n\n- Test before claiming a fix.\n" });
  const created = await saveSoul(input, 0);
  assert.equal(created.revision, 1);
  const file = join(root, ".pkb-intelligence", "souls", "developer", "0000000000000001.md");
  const original = await readFile(file, "utf8");
  const changed = await saveSoul({ ...input, instructions: "Next revision" }, 1);
  assert.equal(changed.revision, 2);
  await assert.rejects(saveSoul(input, 1), (error) =>
    error instanceof SoulConflictError && error.expectedRevision === 1 && error.actualRevision === 2);
  assert.deepEqual(await listSoulRevisions("developer"), [created, changed]);
  assert.deepEqual(await listSouls(), [changed]);
  assert.equal(await readFile(file, "utf8"), original);
  assert.equal(created.instructions, input.instructions);
});

test("only one writer can save the same expected revision", async (t) => {
  await fixture(t);
  const input = draft("review");
  await saveSoul(input, 0);
  const attempts = await Promise.allSettled([
    saveSoul({ ...input, name: "First competing edit" }, 1),
    saveSoul({ ...input, name: "Second competing edit" }, 1),
  ]);
  assert.equal(attempts.filter((attempt) => attempt.status === "fulfilled").length, 1);
  assert.ok(attempts.some((attempt) => attempt.status === "rejected" && attempt.reason instanceof SoulConflictError));
  assert.equal((await getSoul(input.id))?.revision, 2);
  assert.deepEqual((await listSoulRevisions(input.id)).map(({ revision }) => revision), [1, 2]);
});

test("resolves inheritance without expanding project access", async (t) => {
  await fixture(t);
  await saveSoul(draft("master", { projects: ["shared", "master-project"] }), 0);
  await saveSoul(draft("team", { parentId: "master", projects: ["team-project", "shared"] }), 0);
  await saveSoul(draft("child", { parentId: "team", projects: ["child-project", "shared", "shared", "master-project"] }), 0);
  assert.deepEqual((await resolveSoul("child")).projects, ["shared"]);
  assert.equal((await resolveSoul("child")).instructions, "# master\n\n# team\n\n# child");
  await assert.rejects(saveSoul(draft("child", { parentId: "child" }), 1), /cycle/i);
  await assert.rejects(saveSoul(draft("master", { parentId: "child" }), 1), /cycle/i);
  await assert.rejects(saveSoul(draft("orphan", { parentId: "missing" }), 0), /Parent Soul.*not found/i);
  await saveSoul(draft("master"), 1);
  assert.deepEqual((await resolveSoul("child")).projects, []);
  assert.equal((await getSoul("child"))?.revision, 1);
});

test("serializes cross-record writes so simultaneous edits cannot introduce a cycle", async (t) => {
  await fixture(t);
  await saveSoul(draft("alpha"), 0);
  await saveSoul(draft("beta"), 0);
  const attempts = await Promise.allSettled([
    saveSoul(draft("alpha", { parentId: "beta" }), 1),
    saveSoul(draft("beta", { parentId: "alpha" }), 1),
  ]);
  assert.equal(attempts.filter((attempt) => attempt.status === "fulfilled").length, 1);
  assert.ok(attempts.some((attempt) => attempt.status === "rejected" && /cycle/i.test(String(attempt.reason))));
  assert.ok(await resolveSoul("alpha"));
  assert.ok(await resolveSoul("beta"));
});

test("clones and round-trips Markdown exports between KBs without importing revision history", async (t) => {
  const root = await fixture(t);
  await saveSoul(draft("writer", { projects: ["docs"] }), 0);
  const original = await saveSoul(draft("writer", { projects: ["docs"], instructions: "Write.\n\n---\nReview.\n" }), 1);
  const clone = await cloneSoul("writer", "editor", "Editor");
  assert.equal(clone.id, "editor");
  assert.equal(clone.name, "Editor");
  assert.equal(clone.instructions, original.instructions);
  assert.deepEqual(clone.projects, ["docs"]);
  assert.equal(clone.revision, 1);
  await assert.rejects(cloneSoul("writer", "editor"), SoulConflictError);
  const markdown = await exportSoul("writer");
  assert.match(markdown, /^---\n\{/);
  await assert.rejects(importSoul(markdown), SoulConflictError);
  const importedRoot = join(root, "other-vault");
  process.env.KB_ROOT = importedRoot;
  const imported = await importSoul(markdown);
  assert.equal(imported.revision, 1);
  assert.equal(imported.instructions, original.instructions);
  assert.deepEqual(imported.projects, original.projects);
  assert.equal(await getSoul("editor"), null);
  await assert.rejects(importSoul("---js\nconst x = 1;\n---\nMarkdown"), /Expected exported PKB Soul Markdown/);
});

test("rejects unsafe IDs and refuses to read or write through symlinks", async (t) => {
  const root = await fixture(t);
  for (const id of ["../secret", "foo/bar", "foo\\bar", "%2e%2e", "UPPER", "", "a\n"]) {
    await assert.rejects(getSoul(id), /slug/i);
    await assert.rejects(saveSoul(draft(id), 0), /slug/i);
  }
  await assert.rejects(saveSoul(draft("ok", { projects: ["../secret"] }), 0), /slug/i);
  await assert.rejects(saveSoul(draft("ok", { parentId: "foo/bar" }), 0), /slug/i);
  const outside = join(root, "outside");
  const store = join(root, ".pkb-intelligence", "souls");
  await mkdir(outside);
  await symlink(outside, join(root, ".pkb-intelligence"), "junction");
  await assert.rejects(saveSoul(draft("ok"), 0), /Unsafe Soul store directory/);
  assert.deepEqual(await readdir(outside), []);
  await rm(join(root, ".pkb-intelligence"), { force: true });
  await mkdir(store, { recursive: true });
  await symlink(outside, join(store, "redirect"), "junction");
  await assert.rejects(getSoul("redirect"), /Unsafe Soul store directory/);
  await assert.rejects(saveSoul(draft("redirect"), 0), /Unsafe Soul store directory/);
  assert.deepEqual(await readdir(outside), []);
  const realSoul = join(store, "real");
  await mkdir(realSoul);
  const outsideFile = join(outside, "private.md");
  await writeFile(outsideFile, "not part of the Soul store");
  await symlink(outsideFile, join(realSoul, "0000000000000001.md"), "file");
  await assert.rejects(getSoul("real"), /Unsafe Soul revision file/);
  await assert.rejects(saveSoul(draft("real"), 1), /Unsafe Soul revision file/);
  assert.equal(await readFile(outsideFile, "utf8"), "not part of the Soul store");
});
