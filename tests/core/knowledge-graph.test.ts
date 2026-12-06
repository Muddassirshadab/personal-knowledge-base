import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { getKnowledgeGraph } from "@/core/knowledge-graph";

async function fixture(t: TestContext, notes: Record<string, string> = {}) {
  const root = await mkdtemp(join(tmpdir(), "kb-graph-"));
  const previousRoot = process.env.KB_ROOT;
  process.env.KB_ROOT = root;
  t.after(async () => {
    if (previousRoot === undefined) delete process.env.KB_ROOT;
    else process.env.KB_ROOT = previousRoot;
    await rm(root, { recursive: true, force: true });
  });

  await Promise.all(Object.entries(notes).map(async ([file, body]) => {
    const path = join(root, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
  }));
  return root;
}

test("projects directed real links without duplicates, self-links, or note bodies", async (t) => {
  await fixture(t, {
    "a.md": "---\ntitle: A marked title\ntags: [work, 1]\n---\n[[b]] [[b]] [B](b.md) [[a]] [[missing]] [[missing]]\nGraph-fixture secret body.",
    "b.md": "# B\n[[a]] [C](group/c.md) [External](https://example.com)",
    "group/c.md": "# C",
    "isolated.md": "# No links",
    "ignored.txt": "Not a Markdown note",
  });

  const graph = await getKnowledgeGraph();
  assert.deepEqual(graph.edges, [
    { source: "a.md", target: "b.md" },
    { source: "b.md", target: "a.md" },
    { source: "b.md", target: "group/c.md" },
  ]);
  assert.equal(graph.brokenCount, 2);
  assert.deepEqual(graph.nodes, [
    { id: "a.md", title: "A marked title", tags: ["work"], folder: "", href: "/notes/a.md", degree: 1 },
    { id: "b.md", title: "B", tags: [], folder: "", href: "/notes/b.md", degree: 2 },
    { id: "group/c.md", title: "C", tags: [], folder: "group", href: "/notes/group/c.md", degree: 1 },
    { id: "isolated.md", title: "No links", tags: [], folder: "", href: "/notes/isolated.md", degree: 0 },
  ]);
  assert.doesNotMatch(JSON.stringify(graph), /Graph-fixture secret body/);
});

test("encodes note routes per segment without colliding with /notes/new", async (t) => {
  await fixture(t, {
    "new.md": "# Existing note named new",
    "Dépt #1/Plan? 100%.md.md": "# Nested note",
  });

  const { nodes } = await getKnowledgeGraph();
  assert.equal(nodes.find(({ id }) => id === "new.md")?.href, "/notes/new.md");
  assert.equal(
    nodes.find(({ id }) => id.endsWith(".md.md"))?.href,
    "/notes/D%C3%A9pt%20%231/Plan%3F%20100%25.md.md",
  );
});

test("returns an empty graph for an empty KB", async (t) => {
  await fixture(t);
  assert.deepEqual(await getKnowledgeGraph(), { nodes: [], edges: [], brokenCount: 0 });
});

test("reprojects links when notes are added to the Markdown vault", async (t) => {
  const root = await fixture(t, { "a.md": "[[b]]" });
  assert.equal((await getKnowledgeGraph()).brokenCount, 1);

  await writeFile(join(root, "b.md"), "# B");
  const updated = await getKnowledgeGraph();

  assert.equal(updated.brokenCount, 0);
  assert.deepEqual(updated.edges, [{ source: "a.md", target: "b.md" }]);
  assert.deepEqual(updated.nodes.map(({ degree }) => degree), [1, 1]);
});
