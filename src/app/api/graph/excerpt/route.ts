import { NextResponse } from "next/server";
import { listNotes } from "@/core/fs";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const path = new URL(request.url).searchParams.get("path");
  // Only expose a bounded preview for an exact, indexed note path.
  const note = path ? (await listNotes()).find((candidate) => candidate.path === path) : undefined;
  if (!note) return NextResponse.json({ error: "Note not found." }, { status: 404 });
  return NextResponse.json({ excerpt: note.preview }, { headers: { "Cache-Control": "no-store" } });
}
