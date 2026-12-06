"use client";

import { useActionState, useState } from "react";
import type { SoulRecord } from "@/core/intelligence/souls";
import { saveSoulForm } from "./actions";
import styles from "./intelligence.module.css";

export function SoulEditor({ soul, souls, project }: { soul?: SoulRecord; souls: Pick<SoulRecord, "id" | "name">[]; project?: string }) {
  const [state, action, pending] = useActionState(saveSoulForm, { status: "idle" });
  const [draft, setDraft] = useState({
    id: soul?.id ?? "",
    name: soul?.name ?? "",
    parentId: soul?.parentId ?? "",
    projects: soul?.projects.join(", ") ?? "",
    instructions: soul?.instructions ?? "",
  });
  const revision = soul?.revision ?? 0;
  const setField = (name: keyof typeof draft, value: string) =>
    setDraft((current) => ({ ...current, [name]: value }));

  return (
    <form action={action} className={styles.form}>
      <input type="hidden" name="revision" value={revision} />
      {project && <input type="hidden" name="viewProject" value={project} />}
      <div className={styles.fields}>
        <label>
          Identifier
          <input name="id" required maxLength={64} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" placeholder="developer" value={draft.id} readOnly={Boolean(soul)} onChange={(event) => setField("id", event.target.value)} />
        </label>
        <label>
          Display name
          <input name="name" required maxLength={120} placeholder="Developer" value={draft.name} onChange={(event) => setField("name", event.target.value)} />
        </label>
      </div>
      <label>
        Inherit from
        <select name="parentId" value={draft.parentId} onChange={(event) => setField("parentId", event.target.value)}>
          <option value="">No parent</option>
          {souls.filter(({ id }) => id !== draft.id).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      <label>
        Project identifiers
        <input name="projects" maxLength={6500} placeholder="studio, research" value={draft.projects} onChange={(event) => setField("projects", event.target.value)} />
        <span className={styles.muted}>Comma-separated names. These organize context; they do not grant access.</span>
      </label>
      <label>
        Instructions
        <textarea name="instructions" rows={6} maxLength={20_000} value={draft.instructions} onChange={(event) => setField("instructions", event.target.value)} placeholder="Describe how this soul should work. Do not include secrets." />
      </label>
      <div className={styles.formFooter}>
        <button type="submit" disabled={pending} className={styles.primary}>{pending ? "Saving…" : soul ? "Save changes" : "Create soul"}</button>
        {state.status === "error" && <span role="alert" className={styles.error}>{state.message}</span>}
      </div>
    </form>
  );
}
