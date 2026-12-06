import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_VISIBLE_EDGES, MAX_VISIBLE_NODES, getGraphView, getNeighbors, getPositions } from "../../src/components/graph-studio/view-model";
import type { KnowledgeGraph, KnowledgeNode } from "../../src/core/knowledge-graph";

function node(id: string, degree = 0, tags: string[] = []): KnowledgeNode {
  return { id, title: id.split("/").at(-1)!, folder: id.split("/").slice(0, -1).join("/"), href: "/notes/" + id, degree, tags };
}

const input: KnowledgeGraph = {
  nodes: [node("projects/a/Alpha", 1), node("projects/a/sub/Beta", 2, ["remarkable"]), node("notes/Gamma", 1), node("home")],
  edges: [{ source: "projects/a/Alpha", target: "projects/a/sub/Beta" }, { source: "notes/Gamma", target: "projects/a/sub/Beta" }],
  brokenCount: 0,
};

test("includes nested folders, searches tags ignoring case, and hides dangling rendered edges", () => {
  const neighbors = getNeighbors(input);
  const folder = getGraphView(input, neighbors, { query: "", folder: "projects/a", focus: null });
  assert.equal(folder.visible.length, 2);
  assert.equal(folder.edges.length, 1);
  const tag = getGraphView(input, neighbors, { query: " REMARKABLE ", folder: "", focus: null });
  assert.deepEqual(tag.visible.map(({ id }) => id), ["projects/a/sub/Beta"]);
  assert.deepEqual(tag.edges, []);
});

test("local view includes incoming and outgoing neighbors, not the rest of the vault", () => {
  const focus = "projects/a/sub/Beta";
  const local = getGraphView(input, getNeighbors(input), { query: "", folder: "", focus });
  assert.deepEqual(local.visible.map(({ id }) => id), [focus, "notes/Gamma", "projects/a/Alpha"]);
  assert.equal(local.edges.length, 2);
});

test("caps node and edge rendering, accounts for hidden results and lays out every visible node", () => {
  const nodes = Array.from({ length: 210 }, (_, i) => node("note-" + String(i).padStart(3, "0")));
  const graph = {
    nodes,
    edges: nodes.slice(0, 50).flatMap((a) => nodes.slice(0, 50).filter((b) => a !== b).map((b) => ({ source: a.id, target: b.id }))),
    brokenCount: 0,
  };
  const view = getGraphView(graph, getNeighbors(graph), { query: "", folder: "", focus: null });
  assert.equal(view.matchingCount, 210);
  assert.equal(view.visible.length, MAX_VISIBLE_NODES);
  assert.equal(view.edgeCount, 2450);
  assert.equal(view.edges.length, MAX_VISIBLE_EDGES);
  const points = [...getPositions(view.visible).values()];
  assert.equal(points.length, MAX_VISIBLE_NODES);
  assert.equal(new Set(points.map(({ x, y }) => `${x},${y}`)).size, MAX_VISIBLE_NODES);
});
