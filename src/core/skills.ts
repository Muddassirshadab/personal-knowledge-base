import { listNotes } from "./fs";
import type { NoteSummary } from "./types";

/** Skills are explicitly marked Markdown notes; no code is auto-executed. */
export function selectSkills(notes: readonly NoteSummary[]) {
  return notes.filter((note) => note.type === "skill")
    .sort((a, b) => a.title.localeCompare(b.title) || a.path.localeCompare(b.path));
}

export async function listSkills() {
  return selectSkills(await listNotes());
}
