import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { D1MarkdownStore, type DocumentDb } from "../../integrations/cloudflare/d1-markdown";

function adapter() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../../integrations/cloudflare/migrations/0001_pkb_markdown.sql", import.meta.url), "utf8"));
  const prepared: DocumentDb = {
    prepare(sql) {
      const statement = db.prepare(sql);
      const bind = (...args: (string | number)[]) => ({
        bind,
        async first<T>() { return (statement.get(...args) as T | undefined) ?? null; },
        async all<T>() { return { results: statement.all(...args) as T[] }; },
      });
      return bind();
    },
  };
  return { db, store: new D1MarkdownStore(prepared) };
}

test("preserves exact Markdown, scopes records, and rejects stale revision writes", async (t) => {
  const { db, store } = adapter();
  t.after(() => db.close());
  const key = { project: "atlas", kind: "note", path: "meetings/Plan.md" } as const;
  const original = "---\ntitle: Plan\n---\n# नमस्ते\nMore detail.  \n";
  const note = await store.save(key, original, 0);
  assert.equal(note.markdown, original);
  assert.equal(note.revision, 1);
  assert.equal((await store.read(key))?.markdown, original);
  assert.equal(await store.read({ ...key, project: "other" }), null);
  assert.equal(await store.read({ ...key, kind: "memory" }), null);
  await assert.rejects(store.save(key, "duplicate", 0), /Revision conflict/);
  const writes = await Promise.allSettled([store.save(key, "revision one", 1), store.save(key, "revision two", 1)]);
  assert.equal(writes.filter((row) => row.status === "fulfilled").length, 1);
  assert.equal((await store.read(key))?.revision, 2);
  assert.equal((await store.readRevision(key, 1))?.markdown, original);
  assert.equal(await store.readRevision(key, 3), null);
});

test("exports stable pages and excludes other projects, with portable path validation", async (t) => {
  const { db, store } = adapter();
  t.after(() => db.close());
  for (const path of ["b.md", "a.md", "c.md"]) await store.save({ project: "atlas", kind: "note", path }, "# " + path, 0);
  await store.save({ project: "other", kind: "note", path: "private.md" }, "Never crosses project boundary", 0);
  const page = await store.exportPage("atlas", "note", { limit: 2 });
  assert.deepEqual(page.documents.map((item) => item.path), ["a.md", "b.md"]);
  assert.equal(page.next, "b.md");
  const next = await store.exportPage("atlas", "note", { limit: 2, after: page.next! });
  assert.equal(next.next, null);
  assert.deepEqual(next.documents.map((item) => item.path), ["c.md"]);
  for (const path of ["../private.md", "/abs.md", "folder//name.md", "folder/../name.md"]) {
    await assert.rejects(store.save({ project: "atlas", kind: "note", path }, "blocked", 0), /Invalid portable/);
  }
  await assert.rejects(store.save({ project: "atlas", kind: "note", path: "too-large.md" }, "ह".repeat(46000), 0), /128 KiB/);
});
