import type { Metadata } from "next";
import { getKnowledgeGraph } from "@/core/knowledge-graph";
import { GraphLoader } from "@/components/graph-studio/graph-loader";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Graph Studio · PKB" };

export default async function GraphPage() {
  return <GraphLoader graph={await getKnowledgeGraph()} />;
}
