import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, BookOpen, Workflow } from "lucide-react";
import { listSkills } from "@/core/skills";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Skill Library · PKB" };

export default async function SkillsPage() {
  const skills = await listSkills();
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header className="rounded-3xl border bg-linear-to-br from-indigo-50 via-card to-sky-50 p-5 sm:p-8 dark:from-indigo-950/80 dark:to-slate-900">
        <p className="mb-2 flex items-center gap-2 text-xs font-semibold tracking-widest text-indigo-800 uppercase dark:text-indigo-200">
          <Workflow size={16} aria-hidden /> Reusable workflows
        </p>
        <h1 className="text-3xl font-bold tracking-tight sm:text-5xl">Skill Library</h1>
        <p className="mt-3 max-w-xl text-sm text-muted-foreground">
          Playbooks for people and agents, stored as Markdown. Choose when to apply them; nothing runs automatically.
        </p>
      </header>
      <section aria-labelledby="available-skills">
        <h2 id="available-skills" className="mb-3 text-sm font-semibold text-muted-foreground">{skills.length} available</h2>
        {skills.length ? (
          <ul className="overflow-hidden rounded-2xl border bg-card">
            {skills.map((skill) => (
              <li key={skill.path} className="not-last:border-b">
                <Link href={"/notes/" + skill.path.split("/").map(encodeURIComponent).join("/")} className="group flex items-start gap-3 p-4 hover:bg-muted/65 focus-visible:outline-2 focus-visible:outline-offset-[-3px]">
                  <BookOpen size={19} className="mt-1 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold wrap-anywhere">{skill.title}</span>
                    <span className="mt-1 block text-xs text-muted-foreground wrap-anywhere">{skill.path}</span>
                  </span>
                  <ArrowUpRight size={17} className="mt-1 shrink-0 text-muted-foreground group-hover:text-foreground" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <div className="rounded-2xl border border-dashed p-5 text-sm text-muted-foreground">
            No skills yet. Add <code>type: skill</code> in a note’s YAML frontmatter to list it here.
          </div>
        )}
      </section>
    </div>
  );
}
