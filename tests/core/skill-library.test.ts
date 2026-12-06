import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { GET } from "../../src/app/api/graph/excerpt/route";
import { listSkills } from "../../src/core/skills";

test("discovers opt-in workflows and serves only bounded, indexed note excerpts", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kb-skills-"));
  const old = process.env.KB_ROOT;
  process.env.KB_ROOT = root;
  t.after(async () => {
    if (old === undefined) delete process.env.KB_ROOT;
    else process.env.KB_ROOT = old;
    await rm(root, { recursive: true, force: true });
  });

  await mkdir(join(root, "팀 #1"));
  await writeFile(join(root, "teams.md"), "---\ntitle: Zebra\ntype: skill\n---\nOne workflow.");
  await writeFile(join(root, "팀 #1", "a.md"), "---\ntitle: Alpha\ntype: skill\n---\n# Heading\n" + "x".repeat(270) + " hidden tail");
  await writeFile(join(root, "unmarked.md"), "# Ordinary note");
  assert.deepEqual((await listSkills()).map((note) => note.title), ["Alpha", "Zebra"]);

  const endpoint = "https://kb.example/api/graph/excerpt";
  const preview = await GET(new Request(endpoint + "?" + new URLSearchParams({ path: "팀 #1/a.md" })));
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get("cache-control"), "no-store");
  assert.deepEqual(await preview.json(), { excerpt: "x".repeat(220) });

  for (const path of ["", "../teams.md", "팀 #1/a", "not-found.md"]) {
    const missing = await GET(new Request(endpoint + "?" + new URLSearchParams({ path })));
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: "Note not found." });
  }
});
