import type { KnowledgeGraph, KnowledgeNode } from "@/core/knowledge-graph";

export const MAX_VISIBLE_NODES = 180;
export const MAX_VISIBLE_EDGES = 1500;

export function getNeighbors(graph: KnowledgeGraph) {
  const neighbors = new Map<string, Set<string>>();
  for (const node of graph.nodes) neighbors.set(node.id, new Set());
  for (const { source, target } of graph.edges) {
    neighbors.get(source)?.add(target);
    neighbors.get(target)?.add(source);
  }
  return neighbors;
}

export function getGraphView(
  graph: KnowledgeGraph,
  neighbors: ReturnType<typeof getNeighbors>,
  filters: { query: string; folder: string; focus: string | null },
) {
  const { folder, focus } = filters;
  const query = filters.query.trim().toLowerCase();
  const local = focus ? neighbors.get(focus) : undefined;
  const matching = graph.nodes.filter((node) =>
    (!local || node.id === focus || local.has(node.id)) &&
    (!folder || node.folder === folder || node.folder.startsWith(folder + "/")) &&
    (!query || [node.title, node.id, ...node.tags].some((value) => value.toLowerCase().includes(query))),
  );
  const visible = matching.sort((a, b) =>
    Number(b.id === focus) - Number(a.id === focus) ||
    b.degree - a.degree || a.id.localeCompare(b.id),
  ).slice(0, MAX_VISIBLE_NODES);
  const ids = new Set(visible.map(({ id }) => id));
  const links = graph.edges.filter(({ source, target }) => ids.has(source) && ids.has(target));
  return {
    visible,
    edges: links.slice(0, MAX_VISIBLE_EDGES),
    matchingCount: matching.length,
    edgeCount: links.length,
  };
}

export function getPositions(nodes: KnowledgeNode[]) {
  const positions = new Map<string, { x: number; y: number }>();
  const slotsPerRing = [1, 8, 16, 26, 34, 43, 52];
  let capacity = 0;
  let lastRing = 0;
  for (const [ring, slots] of slotsPerRing.entries()) {
    capacity += slots;
    lastRing = ring;
    if (capacity >= nodes.length) break;
  }
  // Give a sparse vault room to breathe instead of packing every note
  // into a few pixels at the center of the default camera.
  const horizontal = Math.min(260, 372 / Math.max(1, lastRing));
  const vertical = Math.min(165, 252 / Math.max(1, lastRing));
  let index = 0;
  for (const [ring, slots] of slotsPerRing.entries()) {
    const count = Math.min(slots, nodes.length - index);
    if (count <= 0) break;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * 2 * Math.PI - Math.PI / 2 + (ring % 2) * 0.13;
      positions.set(nodes[index++].id, {
        x: 450 + Math.cos(angle) * ring * horizontal,
        y: 290 + Math.sin(angle) * ring * vertical,
      });
    }
  }
  return positions;
}
