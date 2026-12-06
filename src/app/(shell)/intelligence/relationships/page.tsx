import Link from "next/link";
import { loadRelationshipGraph, type RelationshipNode } from "@/core/intelligence/relationships";
import styles from "./relationships.module.css";

export const dynamic = "force-dynamic";

const lanes = [
  { key: "soul", name: "Souls", x: 110 },
  { key: "project", name: "Project", x: 327 },
  { key: "record", name: "Memory & handoffs", x: 547 },
  { key: "agent", name: "Agent sources", x: 764 },
] as const;

function short(value: string) {
  const chars = [...value];
  return chars.length > 23 ? chars.slice(0, 22).join("") + "…" : value;
}

function Diagram({ graph }: { graph: NonNullable<Awaited<ReturnType<typeof loadRelationshipGraph>>["graph"]> }) {
  const positions = new Map<string, { x: number; y: number; node: RelationshipNode }>();
  let maxRows = 1;
  for (const lane of lanes) {
    const nodes = graph.nodes.filter((node) => node.kind === lane.key);
    maxRows = Math.max(maxRows, nodes.length);
    nodes.forEach((node, index) => positions.set(node.id, { x: lane.x, y: 86 + index * 67, node }));
  }
  const height = 120 + (maxRows - 1) * 67;
  return (
    <div className={styles.diagram} aria-hidden="true">
      <svg viewBox={`0 0 876 ${height}`}>
        <defs>
          <marker id="relationship-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 0 L 8 4 L 0 8 z" className={styles.arrow} />
          </marker>
        </defs>
        {lanes.map((lane) => <text key={lane.key} className={styles.lane} x={lane.x} y={31}>{lane.name}</text>)}
        {graph.edges.map((edge) => {
          const A = positions.get(edge.from)!;
          const B = positions.get(edge.to)!;
          const sign = Math.sign(B.x - A.x);
          const d = sign === 0
            ? `M ${A.x - 89} ${A.y} C 5 ${A.y}, 5 ${B.y}, ${B.x - 89} ${B.y}`
            : `M ${A.x + 89 * sign} ${A.y} C ${A.x + 116 * sign} ${A.y}, ${B.x - 116 * sign} ${B.y}, ${B.x - 89 * sign} ${B.y}`;
          return <path key={edge.from + edge.to + edge.kind} className={styles.edge} data-inheritance={edge.kind === "inherits from" || undefined} d={d} markerEnd="url(#relationship-arrow)" />;
        })}
        {[...positions.values()].map(({ x, y, node }) => (
          <g className={styles.node} key={node.id} data-kind={node.kind}>
            <title>{node.label}{node.detail ? ": " + node.detail : ""}</title>
            <rect x={x - 89} y={y - 20} width="178" height="40" rx="12" />
            <text x={x} y={y} dominantBaseline="central">{short(node.label)}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}

export default async function RelationshipsPage({ searchParams }: { searchParams: Promise<{ project?: string | string[] }> }) {
  const { project } = await searchParams;
  const { projects, graph } = await loadRelationshipGraph(typeof project === "string" ? project : undefined);
  const byId = new Map(graph?.nodes.map((node) => [node.id, node]));
  function label(id: string) {
    const node = byId.get(id)!;
    return node.href ? <Link href={node.href}>{node.label}</Link> : <span>{node.label}</span>;
  }
  return (
    <div className={styles.studio}>
      <header className={styles.header}>
        <Link href="/intelligence" className={styles.back}>← Intelligence</Link>
        <p className={styles.eyebrow}>LOCAL CONTEXT MAP</p>
        <h1>Project Relationships</h1>
        <p>Trace project memory, session handoffs and recorded Soul assignments. Source attribution is not proof that a claim was verified.</p>
        {graph && (
          <form method="get" action="/intelligence/relationships" className={styles.filter}>
            <label htmlFor="relationships-project">Project</label>
            <select id="relationships-project" name="project" defaultValue={graph.project}>
              {projects.map((id) => <option key={id} value={id}>{id}</option>)}
            </select>
            <button type="submit">Show project</button>
          </form>
        )}
      </header>
      {!graph ? <p className={styles.empty}>No project relationships yet. <Link href="/intelligence">Add project memory or assign a Soul</Link> to start the map.</p> : (
        <section aria-labelledby="project-relationships-title" className={styles.panel}>
          <h2 id="project-relationships-title">{graph.project}</h2>
          <p className={styles.note}>Shows up to eight memory records and eight relevant Souls. Lines reflect local records, not runtime permissions or task dependencies.</p>
          {graph.edges.length ? <>
            <Diagram graph={graph} />
            <h3>Recorded connections</h3>
            <ul className={styles.connections}>
              {graph.edges.map((edge) => (
                <li key={edge.from + edge.to + edge.kind}>
                  <div>{label(edge.from)} <span className={styles.verb}>{edge.kind}</span> {label(edge.to)}</div>
                  {(byId.get(edge.from)?.detail || byId.get(edge.to)?.detail) && (
                    <small>{byId.get(edge.from)?.detail ?? byId.get(edge.to)?.detail}</small>
                  )}
                </li>
              ))}
            </ul>
          </> : <p className={styles.empty}>There are no recorded connections for this project.</p>}
        </section>
      )}
    </div>
  );
}
