import { getProjectContext, listProjects, projectId, type MemoryRecord } from "./memory";
import { listSouls, type SoulRecord } from "./souls";

const CLIENTS = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" } as const;
export const MAX_RECORDS = 8;
export const MAX_SOULS = 8;
const MAX_PROJECTS = 100;

type MemoryItem = Pick<MemoryRecord, "id" | "project" | "kind" | "title" | "status" | "source" | "sessionId">;
type Soul = Pick<SoulRecord, "id" | "name" | "projects" | "parentId">;
export type RelationshipNode = {
  id: string;
  label: string;
  kind: "project" | "soul" | "record" | "agent";
  detail?: string;
  href?: string;
};
export type RelationshipEdge = {
  from: string;
  to: string;
  kind: "contains" | "recorded by" | "assigned to" | "inherits from";
};

export function buildRelationshipGraph(project: string, records: readonly MemoryItem[], souls: readonly Soul[]) {
  const nodes = new Map<string, RelationshipNode>();
  const edges: RelationshipEdge[] = [];
  function add(node: RelationshipNode) { nodes.set(node.id, node); }
  const projectNode = "project:" + project;
  add({ id: projectNode, label: project, kind: "project",
    href: "/intelligence?" + new URLSearchParams({ project: project }) });
  const visibleRecords = [...new Map(records.filter((item) => item.project === project).map((item) => [item.id, item])).values()].slice(0, MAX_RECORDS);
  for (const item of visibleRecords) {
    const id = "record:" + item.id;
    add({ id, label: item.title, kind: "record", detail: item.kind + " · " + item.status +
      (item.sessionId ? " · session " + item.sessionId : "") });
    edges.push({ from: projectNode, to: id, kind: "contains" });
    const client = Object.hasOwn(CLIENTS, item.source) ? CLIENTS[item.source as keyof typeof CLIENTS] : undefined;
    if (item.kind === "handoff" && client) {
      const agent = "agent:" + item.source;
      if (!nodes.has(agent)) add({ id: agent, label: client, kind: "agent", detail: "Source attribution" });
      edges.push({ from: id, to: agent, kind: "recorded by" });
    }
  }
  const byId = new Map(souls.map((soul) => [soul.id, soul]));
  const assigned = [...byId.values()].filter((soul) => soul.projects.includes(project)).slice(0, MAX_SOULS);
  const visibleSouls = new Set(assigned.map((soul) => soul.id));
  for (const soul of assigned) {
    if (visibleSouls.size >= MAX_SOULS) break;
    if (soul.parentId && byId.has(soul.parentId)) visibleSouls.add(soul.parentId);
  }
  for (const id of visibleSouls) {
    const soul = byId.get(id)!;
    const nodeId = "soul:" + id;
    const assignment = soul.projects.includes(project);
    add({ id: nodeId, label: soul.name, kind: "soul", href: "/intelligence?" + new URLSearchParams({ project, soul: id }) });
    if (assignment) edges.push({ from: nodeId, to: projectNode, kind: "assigned to" });
    if (soul.parentId !== soul.id && soul.parentId && visibleSouls.has(soul.parentId)) {
      edges.push({ from: nodeId, to: "soul:" + soul.parentId, kind: "inherits from" });
    }
  }
  return { project, nodes: [...nodes.values()], edges };
}

export async function loadRelationshipGraph(requested?: string) {
  const [recordProjects, souls] = await Promise.all([listProjects(), listSouls()]);
  const all = [...new Set([...recordProjects, ...souls.flatMap((soul) => soul.projects)])]
    .filter((id) => projectId.safeParse(id).success).sort();
  const selected = requested && all.includes(requested) ? requested : all[0];
  const projects = all.slice(0, MAX_PROJECTS);
  if (selected && !projects.includes(selected)) projects[projects.length - 1] = selected;
  if (!selected) return { projects, graph: null };
  const { items } = await getProjectContext(selected, { limit: MAX_RECORDS, maxChars: 16_000 });
  return { projects, graph: buildRelationshipGraph(selected, items, souls) };
}
