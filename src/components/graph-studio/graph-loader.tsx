"use client";

import dynamic from "next/dynamic";
import type { KnowledgeGraph } from "@/core/knowledge-graph";

const GraphStudio = dynamic(() => import("./graph-studio"), {
  ssr: false,
  loading: () => (
    <div role="status" className="rounded-3xl border bg-card p-8 text-muted-foreground">
      Loading Graph Studio…
    </div>
  ),
});

export function GraphLoader({ graph }: { graph: KnowledgeGraph }) {
  return <GraphStudio graph={graph} />;
}
