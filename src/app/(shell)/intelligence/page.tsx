import Link from "next/link";
import { getProjectContext, listProjects } from "@/core/intelligence/memory";
import { listSouls } from "@/core/intelligence/souls";
import { SoulEditor } from "./soul-editor";
import { CaptureMemory, ReviewDraft } from "./memory-forms";
import styles from "./intelligence.module.css";

export const dynamic = "force-dynamic";

type Parameters = Record<string, string | string[] | undefined>;
const scalar = (input: string | string[] | undefined) => typeof input === "string" ? input : "";

function studioHref(fields: { soul?: string; project?: string; q?: string }) {
  const params = new URLSearchParams();
  if (fields.soul) params.set("soul", fields.soul);
  if (fields.project) params.set("project", fields.project);
  if (fields.q) params.set("q", fields.q);
  return params.size ? `/intelligence?${params}` : "/intelligence";
}

function readableDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleDateString("en", {
    dateStyle: "medium",
    timeZone: "UTC",
  });
}

export default async function IntelligencePage({ searchParams }: { searchParams: Promise<Parameters> }) {
  const [params, souls, projects] = await Promise.all([searchParams, listSouls(), listProjects()]);
  const soul = souls.find(({ id }) => id === scalar(params.soul));
  const project = projects.find((id) => id === scalar(params.project)) ?? projects[0];
  const query = scalar(params.q).trim().slice(0, 180);
  const context = project ? await getProjectContext(project, { query: query || undefined, limit: 18, maxChars: 16_000, includeFullBodies: true }) : undefined;
  const recent = query && project
    ? await getProjectContext(project, { limit: 18, maxChars: 16_000 })
    : context;
  const handoff = recent?.items.filter((item) => item.kind === "handoff" && item.status === "reviewed")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const href = (soulId?: string) => studioHref({ soul: soulId, project, q: query });

  return (
    <div className={styles.studio}>
      <header className={styles.hero}>
        <span className={styles.eyebrow}>LOCAL INTELLIGENCE</span>
        <h1>Soul Studio</h1>
        <Link className={styles.secondary} href="/intelligence/relationships">Browse relationships</Link>
        <p>Shape how an agent works, then inspect the project context it can pick up in a later session.</p>
      </header>
      <div className={styles.workspace}>
        <section className={styles.panel} aria-labelledby="souls-title">
          <div className={styles.panelHeading}>
            <div>
              <span className={styles.eyebrow}>01 · PROFILES</span>
              <h2 id="souls-title">Souls</h2>
            </div>
            <Link href={href()} className={styles.secondary} aria-current={!soul ? "page" : undefined}>New soul</Link>
          </div>
          <p className={styles.muted}>Reusable instructions and project associations stored in your local knowledge base.</p>
          {souls.length ? <ul className={styles.soulList} aria-label="Saved souls">
            {souls.map((item) => (
              <li key={item.id}>
                <Link href={href(item.id)} className={styles.pill} aria-current={item.id === soul?.id ? "page" : undefined}>{item.name}</Link>
              </li>
            ))}
          </ul> : <p className={styles.empty}>No souls yet. Create one below.</p>}
          <h3 className={styles.editorTitle}>{soul?.name ?? "Create a soul"}</h3>
          {soul && <p className={styles.muted}>Revision {soul.revision} · Updated {readableDate(soul.updatedAt)}</p>}
          {soul && scalar(params.saved) === "1" && <p role="status" className={styles.muted}>Soul saved.</p>}
          <SoulEditor key={soul ? `${soul.id}:${soul.revision}` : "new"} soul={soul} project={project} souls={souls.map(({ id, name }) => ({ id, name }))} />
        </section>

        <section className={styles.panel} aria-labelledby="memory-title">
          <div className={styles.panelHeading}>
            <div>
              <span className={styles.eyebrow}>02 · CONTEXT</span>
              <h2 id="memory-title">Project memory</h2>
            </div>
          </div>
          <CaptureMemory key={project ?? "new"} project={project} soul={soul?.id} />
          {!project ? <p className={styles.empty}>No project memories yet. Record a decision, correction, or session handoff to see it here.</p> : (
            <>
              <form action="/intelligence" method="get" className={styles.filter}>
                {soul && <input type="hidden" name="soul" value={soul.id} />}
                <label>
                  Project
                  <select name="project" key={project} defaultValue={project}>
                    {projects.map((id) => <option key={id} value={id}>{id}</option>)}
                  </select>
                </label>
                <label>
                  Find in memory
                  <input type="search" name="q" key={query} defaultValue={query} maxLength={180} placeholder="Decisions, sources, or tags" />
                </label>
                <button className={styles.secondary} type="submit">Apply</button>
              </form>
              <div className={styles.handoff}>
                <span className={styles.eyebrow}>RESUME · RECENT HANDOFF</span>
                {handoff ? <>
                  <h3>{handoff.title}</h3>
                  <p className={styles.muted}>{readableDate(handoff.createdAt)}{handoff.source ? ` · ${handoff.source}` : ""}</p>
                  <p className={styles.excerpt}>{handoff.body.slice(0, 600)}{handoff.body.length > 600 ? "…" : ""}</p>
                </> : <p className={styles.muted}>No reviewed handoff found in the recent records for this project.</p>}
              </div>
              {context?.items.length ? <ul className={styles.memoryList} aria-label="Project memory records">
                {context.items.map((item) => (
                  <li key={item.id}>
                    <details className={styles.record}>
                      <summary><span>{item.title}</span><span className={styles.tag}>{item.kind} · {item.status}</span></summary>
                      <p className={styles.muted}>{readableDate(item.createdAt)}{item.source ? ` · ${item.source}` : ""}</p>
                      <p className={styles.excerpt}>{item.body}</p>
                      {item.tags.length > 0 && <p className={styles.muted}>Tags: {item.tags.join(", ")}</p>}
                      {item.evidence.length > 0 && <p className={styles.muted}>Evidence references: {item.evidence.join(", ")}</p>}
                      {item.status === "draft" && <ReviewDraft id={item.id} project={project} soul={soul?.id} />}
                    </details>
                  </li>
                ))}
              </ul> : <p className={styles.empty}>{query ? "No memory matches this search." : "No memories recorded for this project yet."}</p>}
            </>
          )}
        </section>
      </div>
      <footer className={styles.footnote}>Local storage only. Soul profiles organize context; they are not access controls.</footer>
    </div>
  );
}
