"use client";

import { useActionState } from "react";
import { reviewDraftMemory, saveManualMemory } from "./actions";
import styles from "./intelligence.module.css";

export function CaptureMemory({ project, soul }: { project?: string; soul?: string }) {
  const [state, action, pending] = useActionState(saveManualMemory, { status: "idle" });
  return (
    <details className={styles.capture}>
      <summary>Add project memory</summary>
      <form action={action} className={styles.form}>
        {soul && <input type="hidden" name="viewSoul" value={soul} />}
        <div className={styles.fields}>
          <label>Project identifier<input name="project" required maxLength={64} defaultValue={project} placeholder="my-project" pattern="[a-z0-9](?:[a-z0-9]|-){0,63}" /></label>
          <label>Kind<select name="kind" defaultValue="decision">
            <option value="memory">Memory</option>
            <option value="decision">Decision</option>
            <option value="correction">Correction</option>
            <option value="workflow">Workflow</option>
            <option value="handoff">Session handoff</option>
          </select></label>
        </div>
        <label>Title<input name="title" required maxLength={180} /></label>
        <label>Note<textarea name="body" required maxLength={6400} rows={4} placeholder="Record what happened, why it matters, and any next step. Do not include credentials." /></label>
        <label>Tags (optional)<input name="tags" maxLength={500} placeholder="architecture, current" /></label>
        <div className={styles.formFooter}>
          <button className={styles.primary} type="submit" disabled={pending}>{pending ? "Saving…" : "Save memory"}</button>
          {state.status === "error" && <span className={styles.error} role="alert">{state.message}</span>}
        </div>
      </form>
    </details>
  );
}

export function ReviewDraft({ project, id, soul }: { project: string; id: string; soul?: string }) {
  const [state, action, pending] = useActionState(reviewDraftMemory, { status: "idle" });
  return (
    <form action={action} className={styles.form}>
      {soul && <input type="hidden" name="viewSoul" value={soul} />}
      <input type="hidden" name="project" value={project} />
      <input type="hidden" name="id" value={id} />
      <div className={styles.formFooter}>
        <button className={styles.secondary} type="submit" disabled={pending}>{pending ? "Saving…" : "Mark reviewed"}</button>
        {state.status === "error" && <span className={styles.error} role="alert">{state.message}</span>}
      </div>
    </form>
  );
}
