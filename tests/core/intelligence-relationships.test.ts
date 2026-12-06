import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRelationshipGraph, MAX_RECORDS, MAX_SOULS } from "../../src/core/intelligence/relationships";

test("includes only selected project records and attributes actual handoffs to known agents", () => {
  const graph = buildRelationshipGraph("atlas", [
    { id: "m1", project: "atlas", title: "Draft turn", status: "draft", kind: "handoff", source: "claude", sessionId: "turn-1" },
    { id: "m2", project: "atlas", title: "Provider-neutral", status: "reviewed", kind: "handoff", source: "mcp" },
    { id: "m3", project: "atlas", title: "Ordinary record", status: "draft", kind: "memory", source: "opencode" },
    { id: "m4", project: "other", title: "Different project", status: "reviewed", kind: "handoff", source: "codex" },
  ], [{ id: "s1", name: "Parent", projects: [] }, { id: "s2", name: "Child", projects: ["atlas"], parentId: "s1" }]);
  assert.deepEqual(graph.nodes.filter((node) => node.kind === "agent").map((node) => node.label), ["Claude Code"]);
  assert.deepEqual(graph.edges.filter((edge) => edge.kind === "contains").map((edge) => edge.to), ["record:m1", "record:m2", "record:m3"]);
  assert.deepEqual(graph.edges.filter((edge) => edge.kind === "assigned to"), [{ from: "soul:s2", to: "project:atlas", kind: "assigned to" }]);
  assert.ok(graph.edges.some((edge) => edge.from === "soul:s2" && edge.to === "soul:s1" && edge.kind === "inherits from"));
  assert.match(graph.nodes.find((node) => node.id === "record:m1")?.detail ?? "", /draft.*session turn-1/);
});

test("limits graph size, deduplicates records and does not fabricate links to missing profiles", () => {
  const records = Array.from({ length: 20 }, (_, i) => ({
    id: "m" + i, project: "atlas", kind: "decision" as const,
    status: "reviewed" as const, title: "Record " + i, source: "manual" as const,
  }));
  const souls = Array.from({ length: 20 }, (_, i) => ({
    id: "s" + i, name: "Soul " + i, projects: ["atlas"], parentId: "missing",
  }));
  const graph = buildRelationshipGraph("atlas", [records[0], ...records], souls);
  assert.equal(graph.nodes.filter((node) => node.kind === "record").length, MAX_RECORDS);
  assert.equal(graph.nodes.filter((node) => node.kind === "soul").length, MAX_SOULS);
  assert.equal(new Set(graph.nodes.map((node) => node.id)).size, graph.nodes.length);
  assert.ok(graph.edges.every((edge) => edge.kind === "assigned to" || edge.kind === "contains"));
  const ids = new Set(graph.nodes.map((node) => node.id));
  assert.ok(graph.edges.every((edge) => ids.has(edge.from) && ids.has(edge.to)));
});
