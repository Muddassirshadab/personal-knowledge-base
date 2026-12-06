"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { saveSoul, SoulConflictError } from "@/core/intelligence/souls";
import { memoryKind, projectId, remember, reviewMemory } from "@/core/intelligence/memory";

export type SoulFormState =
  | { status: "idle" }
  | { status: "error"; message: string };

const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64);
const schema = z.object({
  id: slug,
  name: z.string().trim().min(1).max(120),
  instructions: z.string().max(20_000),
  projects: z.array(slug).max(100),
  parentId: slug.optional(),
  revision: z.number().int().nonnegative().safe(),
});

export async function saveSoulForm(
  _previous: SoulFormState,
  formData: FormData,
): Promise<SoulFormState> {
  const field = (key: string) => {
    const value = formData.get(key);
    return typeof value === "string" ? value : "";
  };
  const revision = field("revision");
  const parsed = schema.safeParse({
    id: field("id").trim(),
    name: field("name"),
    instructions: field("instructions"),
    projects: Array.from(new Set(field("projects").split(/[,\n]+/).map((item) => item.trim()).filter(Boolean))),
    parentId: field("parentId").trim() || undefined,
    revision: /^\d+$/.test(revision) ? Number(revision) : NaN,
  });
  if (!parsed.success) return { status: "error", message: "Check the name, identifiers, and field lengths." };
  const { revision: expectedRevision, ...draft } = parsed.data;
  if (draft.parentId === draft.id) return { status: "error", message: "A soul cannot inherit from itself." };
  try {
    await saveSoul(draft, expectedRevision);
  } catch (error) {
    return { status: "error", message: error instanceof SoulConflictError
      ? "This soul changed in another session. Copy your edits, then reload to get the latest revision."
      : "Could not save. Check the parent and project identifiers before retrying." };
  }
  revalidatePath("/intelligence");
  const next = new URLSearchParams({ soul: draft.id, saved: "1" });
  const project = field("viewProject");
  if (slug.safeParse(project).success) next.set("project", project);
  redirect(`/intelligence?${next}`);
}

const readField = (data: FormData, key: string) => {
  const value = data.get(key);
  return typeof value === "string" ? value : "";
};
const memoryForm = z.object({
  project: projectId,
  kind: memoryKind,
  title: z.string().trim().min(1).max(180),
  body: z.string().trim().min(1).max(6400),
  tags: z.array(z.string().max(40)).max(12),
});
function finishMemory(formData: FormData, project: string) {
  const params = new URLSearchParams({ project });
  const soul = readField(formData, "viewSoul");
  if (slug.safeParse(soul).success) params.set("soul", soul);
  revalidatePath("/intelligence");
  redirect(`/intelligence?${params}#memory-title`);
}

export async function saveManualMemory(
  _state: SoulFormState,
  data: FormData,
): Promise<SoulFormState> {
  const parsed = memoryForm.safeParse({
    project: readField(data, "project").trim(),
    kind: readField(data, "kind"),
    title: readField(data, "title"),
    body: readField(data, "body"),
    tags: readField(data, "tags").split(",").map((tag) => tag.trim()).filter(Boolean),
  });
  if (!parsed.success) return { status: "error", message: "Check the project identifier and field lengths." };
  try {
    await remember({ ...parsed.data, source: "manual" });
  } catch {
    return { status: "error", message: "Could not save the memory. Remove any credentials and check that local storage is available." };
  }
  finishMemory(data, parsed.data.project);
  return { status: "idle" };
}

export async function reviewDraftMemory(
  _state: SoulFormState,
  data: FormData,
): Promise<SoulFormState> {
  const project = projectId.safeParse(readField(data, "project"));
  const id = readField(data, "id");
  if (!project.success || !/^[a-f0-9]{64}$/.test(id)) return { status: "error", message: "Invalid project or record identifier." };
  try {
    await reviewMemory(project.data, id);
  } catch {
    return { status: "error", message: "Could not mark this draft reviewed. Reload and check that the record still exists." };
  }
  finishMemory(data, project.data);
  return { status: "idle" };
}
