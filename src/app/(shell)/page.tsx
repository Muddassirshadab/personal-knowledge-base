import Link from "next/link";
import { ArrowDownRight, ArrowRight, BookOpen, GitFork, Layers, Plus } from "lucide-react";
import { listNotes } from "@/core/fs";
import styles from "./home.module.css";

export const dynamic = "force-dynamic";

const dateFormatter = new Intl.DateTimeFormat("en", { dateStyle: "medium" });
const shortcuts = [
  { href: "/graph", title: "Graph Studio", text: "Follow the links between your notes.", icon: GitFork },
  { href: "/skills", title: "Skill Library", text: "Find reusable workflows for your agents.", icon: Layers },
] as const;

function noteHref(path: string) {
  return "/notes/" + path.split("/").map(encodeURIComponent).join("/");
}

export default async function HomePage() {
  const notes = await listNotes();
  const [latest, ...older] = notes.slice(0, 20);
  const noteCount = `${notes.length.toLocaleString("en")} ${notes.length === 1 ? "note" : "notes"}`;

  return (
    <div className={styles.home}>
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>Personal knowledge base</p>
          <h1>Command Center</h1>
          <p className={styles.intro}>Pick up your notes or explore the connections between them.</p>
        </div>
        <span className={styles.count}><BookOpen aria-hidden="true" />{noteCount}</span>
      </header>

      <div className={styles.deck}>
        <section className={styles.resume} aria-labelledby="resume-heading">
          <div className={styles.resumeContent}>
            <p className={styles.eyebrow}><ArrowDownRight aria-hidden="true" /> Resume context</p>
            {latest ? (
              <>
                <h2 id="resume-heading">{latest.title}</h2>
                <p className={styles.meta}>
                  <span>{latest.path}</span>
                  <time dateTime={latest.mtime}>Updated {dateFormatter.format(new Date(latest.mtime))}</time>
                </p>
                {latest.preview && <p className={styles.preview}>{latest.preview}</p>}
                <Link href={noteHref(latest.path)} className={styles.action}>Open latest note <ArrowRight aria-hidden="true" /></Link>
              </>
            ) : (
              <>
                <h2 id="resume-heading">Start with a note</h2>
                <p className={styles.preview}>Add your first Markdown note. Your latest work will appear here.</p>
                <Link href="/notes/new" className={styles.action}>Create a note <Plus aria-hidden="true" /></Link>
              </>
            )}
          </div>
        </section>

        <nav className={styles.shortcuts} aria-label="Workspace shortcuts">
          <p className={styles.eyebrow}>Explore workspace</p>
          {shortcuts.map(({ href, title, text, icon: Icon }) => (
            <Link key={href} href={href} className={styles.shortcut}>
              <span className={styles.shortcutIcon}><Icon aria-hidden="true" /></span>
              <span><strong>{title}</strong><small>{text}</small></span>
              <ArrowRight className={styles.arrow} aria-hidden="true" />
            </Link>
          ))}
        </nav>
      </div>

      <section className={styles.recent} aria-labelledby="recent-heading">
        <div className={styles.recentHead}>
          <h2 id="recent-heading">Recent notes</h2>
          <Link href="/browse" className={styles.textLink}>Browse all <ArrowRight aria-hidden="true" /></Link>
        </div>
        {older.length ? (
          <ul className={styles.list}>
            {older.map((note) => (
              <li key={note.path}>
                <Link href={noteHref(note.path)} className={styles.row}>
                  <BookOpen className={styles.noteIcon} aria-hidden="true" />
                  <span className={styles.noteIdentity}><strong>{note.title}</strong><small>{note.path}</small></span>
                  <time dateTime={note.mtime}>{dateFormatter.format(new Date(note.mtime))}</time>
                  <ArrowRight className={styles.arrow} aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.empty}>{latest ? "Older notes will appear here as you add them." : "No recent notes yet."}</p>
        )}
      </section>
    </div>
  );
}
