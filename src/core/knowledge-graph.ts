import { listNotes } from "./fs";
import { buildLinkIndex } from "./links";

export interface KnowledgeNode {
  /** Path relative to the KB root, including the Markdown extension. */
  id: string;
  title: string;
  tags: string[];
  /** Relative parent folder, or an empty string for a root note. */
  folder: string;
  href: string;
  /** Number of unique neighbors, regardless of link direction. */
  degree: number;
}

export interface KnowledgeEdge {
  source: string;
  target: string;
}

export interface KnowledgeGraph {
  nodes: KnowledgeNode[];
  edges: KnowledgeEdge[];
  /** Number of unresolved link references, before deduplication. */
  brokenCount: number;
}

/** Read-only graph projection of the existing Markdown link index. */
export async function getKnowledgeGraph(): Promise<KnowledgeGraph> {
  // Build the index first so the second listNotes() call can reuse its cache.
  const index = await buildLinkIndex();
  const notes = (await listNotes()).slice().sort((a, b) => a.path.localeCompare(b.path, "en"));
  const neighbors = new Map(notes.map(({ path }) => [path, new Set<string>()]));
  const edges: KnowledgeEdge[] = [];

  for (const { path: source } of notes) {
    const destinations = new Set<string>();
    for (const { target } of index.outbound.get(source) ?? []) {
      if (target === null || target === source || !neighbors.has(target)) continue;
      destinations.add(target);
    }

    for (const target of destinations) {
      edges.push({ source, target });
      neighbors.get(source)!.add(target);
      neighbors.get(target)!.add(source);
    }
  }

  return {
    nodes: notes.map(({ path, title, tags }) => ({
      id: path,
      title,
      tags: tags.filter((tag) => typeof tag === "string"),
      folder: path.split("/").slice(0, -1).join("/"),
      // The catch-all route accepts the full filename. Keeping the extension
      // also avoids the reserved /notes/new route and handles foo.md.md.
      href: "/notes/" + path.split("/").map(encodeURIComponent).join("/"),
      degree: neighbors.get(path)!.size,
    })),
    edges,
    brokenCount: index.broken.filter(({ from }) => neighbors.has(from)).length,
  };
}
