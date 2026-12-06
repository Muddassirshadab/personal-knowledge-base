"use client";

import Link from "next/link";
import { gsap } from "gsap";
import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Focus, Maximize2, Minus, Network, Plus, Search } from "lucide-react";
import type { KnowledgeGraph } from "@/core/knowledge-graph";
import { getGraphView, getNeighbors, getPositions } from "./view-model";
import styles from "./graph-studio.module.css";
import { NoteExcerpt } from "./note-excerpt";

const DEFAULT_CAMERA = { x: 0, y: 0, zoom: 1 };

export default function GraphStudio({ graph }: { graph: KnowledgeGraph }) {
  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState("");
  const [selection, setSelection] = useState<string | null>(null);
  const [keyboardNode, setKeyboardNode] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [camera, setCamera] = useState(DEFAULT_CAMERA);
  const studio = useRef<HTMLElement>(null);
  const inspector = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const neighbors = useMemo(() => getNeighbors(graph), [graph]);
  const byId = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph.nodes]);
  const folders = useMemo(() => [...new Set(graph.nodes.flatMap(({ folder }) => {
    const parts = folder ? folder.split("/") : [];
    return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
  }))].sort(), [graph.nodes]);
  const view = useMemo(() => getGraphView(graph, neighbors, { query, folder, focus }), [graph, neighbors, query, folder, focus]);
  const positions = useMemo(() => getPositions(view.visible), [view]);
  const tabStop = keyboardNode && positions.has(keyboardNode) ? keyboardNode : view.visible[0]?.id;
  const current = selection ? byId.get(selection) : undefined;
  const related = current ? [...(neighbors.get(current.id) ?? [])].flatMap((id) => {
    const node = byId.get(id);
    return node ? [node] : [];
  }).sort((a, b) => a.title.localeCompare(b.title)) : [];

  useLayoutEffect(() => {
    if (!studio.current) return;
    const motion = gsap.matchMedia(studio.current);
    motion.add("(prefers-reduced-motion: no-preference)", () => {
      gsap.timeline({ defaults: { ease: "power2.out", clearProps: "opacity,transform" } })
        .from("[data-graph-hero]", { y: 13, opacity: 0, duration: 0.35 })
        .from("[data-graph-metric]", { y: 7, opacity: 0, duration: 0.28, stagger: 0.05 }, "-=0.30")
        .from("[data-graph-surface]", { y: 10, opacity: 0, duration: 0.32, stagger: 0.06 }, "-=0.25");
    });
    return () => motion.revert();
  }, []);

  const selectedId = current?.id;
  useLayoutEffect(() => {
    const panel = inspector.current;
    if (!panel || !selectedId) return;
    const motion = gsap.matchMedia();
    motion.add("(prefers-reduced-motion: no-preference)", () => {
      gsap.from(panel, { y: 6, opacity: 0.4, duration: 0.22, ease: "power2.out", clearProps: "opacity,transform" });
    });
    return () => motion.revert();
  }, [selectedId]);

  function move(x: number, y: number) {
    setCamera((old) => ({
      ...old,
      x: Math.min(2500, Math.max(-2500, old.x + x)),
      y: Math.min(2500, Math.max(-2500, old.y + y)),
    }));
  }

  function zoom(delta: number) {
    setCamera((old) => ({ ...old, zoom: Math.min(3, Math.max(0.5, old.zoom + delta)) }));
  }

  function startDrag(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0 || event.pointerType === "touch" ||
        (event.target as Element).closest("[data-graph-node]")) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function updateDrag(event: PointerEvent<SVGSVGElement>) {
    const last = drag.current;
    const matrix = event.currentTarget.getScreenCTM();
    if (last?.id !== event.pointerId || !matrix || !matrix.a || !matrix.d) return;
    move((event.clientX - last.x) / matrix.a, (event.clientY - last.y) / matrix.d);
    drag.current = { id: last.id, x: event.clientX, y: event.clientY };
  }

  function changeScope(id: string | null) {
    setFocus(id);
    setQuery("");
    setFolder("");
    setCamera(DEFAULT_CAMERA);
  }

  return (
    <section ref={studio} className={styles.studio} aria-labelledby="graph-title">
      <header className={styles.header}>
        <div data-graph-hero>
          <p className={styles.eyebrow}><Network size={15} aria-hidden /> PKB WORKSPACE / EXPLORER</p>
          <h1 id="graph-title">Graph Studio</h1>
          <p>See how your notes connect. Select one to follow its links.</p>
        </div>
        <dl className={styles.metrics}>
          <div data-graph-metric><dt>Notes</dt><dd>{graph.nodes.length}</dd></div>
          <div data-graph-metric><dt>Links</dt><dd>{graph.edges.length}</dd></div>
          <div data-graph-metric><dt><Link href="/stats">Broken links</Link></dt><dd>{graph.brokenCount}</dd></div>
        </dl>
      </header>

      <div className={styles.workspace}>
        <div className={styles.canvasPanel} data-graph-surface>
          <div className={styles.toolbar}>
            <label className={styles.search}>
              <Search size={16} aria-hidden />
              <span className="sr-only">Search notes</span>
              <input type="search" placeholder="Search notes or tags" value={query} onChange={(event) => setQuery(event.target.value)} />
            </label>
            <label>
              <span className="sr-only">Filter by folder</span>
              <select className={styles.control} value={folder} onChange={(event) => setFolder(event.target.value)}>
                <option value="">All folders</option>
                {folders.map((path) => <option key={path} value={path}>{path}</option>)}
              </select>
            </label>
            {focus && <button className={styles.control} onClick={() => changeScope(null)}>Back to global graph</button>}
          </div>
          <p id="graph-keys" className="sr-only">Use arrow keys to move between notes, then Enter or Space to inspect one.</p>
          <div className={styles.canvas}>
            {view.visible.length ? (
              <svg viewBox="0 0 900 580" className={styles.network} aria-label="Note connections graph" aria-describedby="graph-keys" role="group"
                onPointerDown={startDrag} onPointerMove={updateDrag}
                onLostPointerCapture={() => { drag.current = null; }}>
                <g transform={`translate(${camera.x + 450} ${camera.y + 290}) scale(${camera.zoom}) translate(-450 -290)`}>
                  {view.edges.map(({ source, target }) => {
                    const a = positions.get(source)!;
                    const b = positions.get(target)!;
                    const active = selection === source || selection === target;
                    return <line key={JSON.stringify([source, target])} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                      className={active ? styles.activeEdge : styles.edge} vectorEffect="non-scaling-stroke" aria-hidden />;
                  })}
                  {view.visible.map((node, index) => {
                    const { x, y } = positions.get(node.id)!;
                    const active = node.id === selection;
                    const radius = Math.min(13, 6 + Math.sqrt(node.degree));
                    const label = node.title.length > 24 ? node.title.slice(0, 23) + "…" : node.title;
                    return (
                      <g key={node.id} transform={`translate(${x} ${y})`} tabIndex={tabStop === node.id ? 0 : -1} role="button"
                        aria-label={node.title} aria-pressed={active} data-graph-node
                        className={active ? styles.activeNode : styles.node}
                        onFocus={() => setKeyboardNode(node.id)} onClick={() => setSelection(node.id)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            setSelection(node.id);
                            return;
                          }
                          const count = view.visible.length;
                          const next = ({
                            ArrowRight: (index + 1) % count,
                            ArrowDown: (index + 1) % count,
                            ArrowLeft: (index - 1 + count) % count,
                            ArrowUp: (index - 1 + count) % count,
                            Home: 0,
                            End: count - 1,
                          } as Record<string, number>)[event.key];
                          if (next === undefined) return;
                          event.preventDefault();
                          event.currentTarget.parentElement
                            ?.querySelectorAll<SVGGElement>("[data-graph-node]")[next]?.focus();
                        }}>
                        <title>{node.title}</title>
                        <circle r={Math.max(radius + 4, 14)} fill="transparent" />
                        <circle r={radius + 5} className={styles.halo} />
                        <circle r={radius} className={styles.dot} />
                        {(view.visible.length <= 24 || active) && <text y={radius + 17} textAnchor="middle" aria-hidden>{label}</text>}
                      </g>
                    );
                  })}
                </g>
              </svg>
            ) : (
              <div className={styles.empty}>{graph.nodes.length ? "No notes match these filters." : "Add a Markdown note to start your graph."}</div>
            )}
          </div>
          <div className={styles.footer}>
            <p aria-live="polite">
              {focus ? "Local view" : "Global view"} · {view.visible.length} of {view.matchingCount} matching notes
              {view.edgeCount > view.edges.length ? ` · ${view.edges.length} of ${view.edgeCount} links` : ""}
            </p>
            <div className={styles.buttons} role="group" aria-label="Graph camera">
              {([
                ["Pan left", ArrowLeft, () => move(70, 0)],
                ["Pan up", ArrowUp, () => move(0, 70)],
                ["Pan down", ArrowDown, () => move(0, -70)],
                ["Pan right", ArrowRight, () => move(-70, 0)],
                ["Zoom out", Minus, () => zoom(-0.25)],
                ["Zoom in", Plus, () => zoom(0.25)],
                ["Reset view", Maximize2, () => setCamera(DEFAULT_CAMERA)],
              ] as const).map(([label, Icon, action]) => (
                <button key={label} className={styles.control} aria-label={label} title={label} onClick={action}><Icon size={15} aria-hidden /></button>
              ))}
            </div>
          </div>
        </div>
        <aside className={styles.inspector} aria-label="Note inspector" data-graph-surface>
          <div ref={inspector} className={styles.details} key={selectedId ?? "empty"}>
            <p className={styles.eyebrow}>NOTE INSPECTOR</p>
            {current ? (
              <>
                <h2>{current.title}</h2>
                <p className={styles.path}>{current.id}</p>
                {current.tags.length > 0 && <p className={styles.tags}>{current.tags.map((tag) => "#" + tag).join(" ")}</p>}
                <div className={styles.actions}>
                  <Link className={styles.primary} href={current.href}>Open note <ArrowRight size={15} aria-hidden /></Link>
                  <button className={styles.control} onClick={() => changeScope(current.id)}><Focus size={15} aria-hidden /> Focus</button>
                </div>
                <NoteExcerpt key={current.id} id={current.id} />
                <h3>Connected notes <span>({related.length})</span></h3>
                {related.length ? (
                  <ul>
                    {related.map((note) => <li key={note.id}><Link href={note.href}>{note.title}</Link></li>)}
                  </ul>
                ) : <p className={styles.path}>No links to other notes yet.</p>}
              </>
            ) : (
              <>
                <h2>Pick a note</h2>
                <p className={styles.path}>See connected notes, open the original, or focus on its neighborhood.</p>
              </>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
}
