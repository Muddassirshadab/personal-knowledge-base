"use client";

import { useEffect, useState } from "react";
import styles from "./graph-studio.module.css";

type Preview = { text: string } | { error: string };

export function NoteExcerpt({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);

  useEffect(() => {
    if (!open || preview) return;
    const abort = new AbortController();
    fetch("/api/graph/excerpt?" + new URLSearchParams({ path: id }), { signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Preview unavailable.");
        const data: { excerpt: string } = await response.json();
        if (!abort.signal.aborted) setPreview({ text: data.excerpt });
      })
      .catch(() => {
        if (!abort.signal.aborted) setPreview({ error: "Preview unavailable. Try opening the note." });
      });
    return () => abort.abort();
  }, [id, open, preview]);

  return (
    <details className={styles.excerpt} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Note preview</summary>
      {open && (
        <p role="status">
          {preview ? ("error" in preview ? preview.error : preview.text || "This note has no preview.") : "Loading note preview…"}
        </p>
      )}
    </details>
  );
}
