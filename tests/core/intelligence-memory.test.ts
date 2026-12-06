import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { consolidateMemory, getProjectContext, listProjects, remember, reviewMemory } from "../../src/core/intelligence/memory";
import { getHandoffContext, runHandoffHook, summarizeTurn } from "../../src/core/intelligence/handoff";
import { saveSoul } from "../../src/core/intelligence/souls";

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "pkb-intelligence-"));
  const previous = process.env.KB_ROOT;
  process.env.KB_ROOT = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.KB_ROOT;
    else process.env.KB_ROOT = previous;
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

test("portable Markdown memory is isolated, bounded, searchable and deduplicated", async (t) => {
  await fixture(t);
  const input = { project: "alpha", kind: "decision", title: "Pagination design", body: "Cursor pagination " + "x".repeat(3000) } as const;
  const [a,b] = await Promise.all([remember(input), remember({ ...input, body: input.body + "  " })]);
  assert.equal(a.id, b.id);
  await remember({ project: "beta", kind: "correction", title: "Other project", body: "Private beta context." });
  assert.deepEqual(await listProjects(), ["alpha", "beta"]);
  const context = await getProjectContext("alpha", { query: "cursor pagination", maxChars: 256 });
  assert.equal(context.items.length, 1);
  assert.ok(context.summary.length <= 256);
  assert.doesNotMatch(context.summary, /beta/);
  await assert.rejects(getProjectContext("../beta"), /project slug/);
});

test("two hook clients hand off only reviewed context; never open transcript paths", async (t) => {
  await fixture(t);
  const event = { hook_event_name: "Stop", session_id: "session-a", last_assistant_message: "Updated the UI. Next: verify keyboard.", transcript_path: "/does/not/exist" };
  await runHandoffHook("claude", "alpha", event);
  await runHandoffHook("claude", "alpha", event);
  await runHandoffHook("codex", "alpha", { ...event, stop_hook_active: true });
  const draftContext = await getProjectContext("alpha");
  assert.equal(draftContext.items.length, 1);
  assert.equal(draftContext.items[0].status, "draft");
  assert.doesNotMatch(await getHandoffContext("alpha"), /keyboard/);
  await reviewMemory("alpha", draftContext.items[0].id);
  const after = await runHandoffHook("codex", "alpha", { hook_event_name: "SessionStart" });
  assert.match(JSON.stringify(after), /verify keyboard/);
  assert.equal((await getProjectContext("alpha")).items.length, 1);
  assert.doesNotMatch(await getHandoffContext("beta"), /keyboard/);
  await assert.rejects(reviewMemory("beta", draftContext.items[0].id), /does not exist/);
});

test("explicit Soul selection enforces the resolved project allowlist", async (t) => {
  await fixture(t);
  await saveSoul({ id: "developer", name: "Developer", instructions: "Test changes.", projects: ["alpha"] }, 0);
  assert.match(await getHandoffContext("alpha", "developer"), /Test changes/);
  await assert.rejects(getHandoffContext("beta", "developer"), /not authorized/);
  await assert.rejects(runHandoffHook("claude", "beta", { hook_event_name: "Stop" }, "developer"), /not authorized/);
});

test("skips fenced blocks, rejects likely credentials and refuses unsafe record formats", async (t) => {
  const root = await fixture(t);
  assert.doesNotMatch(summarizeTurn("Before\n```js\nignore this\n```\nAfter"), /ignore this/);
  await assert.rejects(remember({ project: "alpha", kind: "memory", title: "Exclude", body: "token=0123456789abcdef" }), /Likely credential/);
  const row = await remember({ project: "alpha", kind: "memory", title: "Valid", body: "A portable Markdown record." });
  await writeFile(path.join(root, ".pkb-intelligence", "memory", "alpha", row.id + ".md"), "---js\nthrow new Error('Never run')\n---\nNo");
  await assert.rejects(getProjectContext("alpha"), /Invalid PKB memory frontmatter/);
});

test("does not traverse symlinked project storage", async (t) => {
  const root = await fixture(t);
  await remember({ project: "alpha", kind: "memory", title: "Title", body: "Body" });
  await symlink(path.join(root, ".pkb-intelligence", "memory", "alpha"), path.join(root, ".pkb-intelligence", "memory", "beta"), "junction");
  await assert.rejects(remember({ project: "beta", kind: "memory", title: "Title", body: "Body" }), /Invalid intelligence storage/);
});

test("optional semantic retrieval can find non-keyword memory without widening the project", async (t) => {
  await fixture(t);
  await remember({ project: "atlas", kind: "decision", title: "Keyboard", body: "Focus rings." });
  await remember({ project: "elsewhere", kind: "decision", title: "Accessibility", body: "Do not mix projects." });
  const embedder = async () => Float32Array.of(1, 0);
  const literal = await getProjectContext("atlas", { query: "accessibility" });
  assert.equal(literal.items.length, 0);
  const semantic = await getProjectContext("atlas", { query: "accessibility", semantic: true, embedder });
  assert.equal(semantic.searchMode, "hybrid");
  assert.deepEqual(semantic.items.map(({ project, title }) => ({ project, title })), [{ project: "atlas", title: "Keyboard" }]);
  const fallback = await getProjectContext("atlas", {
    query: "focus", semantic: true, embedder: async () => { throw new Error("offline"); },
  });
  assert.equal(fallback.searchMode, "lexical-fallback");
  assert.equal(fallback.items.length, 1);
});

test("consolidation creates a traceable draft without replacing reviewed originals", async (t) => {
  await fixture(t);
  await remember({ project: "atlas", kind: "decision", title: "One", body: "Initial decision." });
  await remember({ project: "atlas", kind: "correction", title: "Two", body: "Refined decision." });
  const preview = await consolidateMemory("atlas");
  assert.equal(preview.draft, null);
  assert.equal(preview.evidence.length, 2);
  const saved = await consolidateMemory("atlas", true);
  assert.equal(saved.draft?.status, "draft");
  assert.equal((await getProjectContext("atlas", { reviewedOnly: true })).items.length, 2);
  assert.equal((await getProjectContext("atlas")).items.length, 3);
});
