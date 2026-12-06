/** Database boundary for the future Worker build. This does not expose an HTTP API. */
interface Statement {
  bind(...values: (string | number)[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
}

export interface DocumentDb { prepare(sql: string): Statement }
export type DocumentKind = "note" | "memory" | "soul";
export type DocumentKey = { project: string; kind: DocumentKind; path: string };
export type Document = DocumentKey & { markdown: string; revision: number; updatedAt: string };

function checkScope(project: string, kind: DocumentKind) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(project)) throw new Error("Invalid project slug.");
  if (kind !== "note" && kind !== "memory" && kind !== "soul") throw new Error("Invalid document kind.");
}

function check(key: DocumentKey) {
  checkScope(key.project, key.kind);
  if (key.path.length > 240 || !key.path.endsWith(".md") ||
      /[\\:\u0000-\u001f\u007f]/.test(key.path) ||
      key.path.split("/").some((part) => !part || part.startsWith(".") || part !== part.trim())) {
    throw new Error("Invalid portable Markdown path.");
  }
}

const columns = "project, kind, path, markdown, revision, updated_at AS updatedAt";

export class D1MarkdownStore {
  constructor(private readonly db: DocumentDb) {}

  read(key: DocumentKey): Promise<Document | null> {
    check(key);
    return this.db.prepare("SELECT " + columns + " FROM pkb_documents WHERE project = ? AND kind = ? AND path = ?")
      .bind(key.project, key.kind, key.path).first<Document>();
  }

  /** An expectedRevision of zero creates; every subsequent update is conditional. */
  async save(key: DocumentKey, markdown: string, expectedRevision: number): Promise<Document> {
    check(key);
    if (typeof markdown !== "string" || new TextEncoder().encode(markdown).length > 131072) {
      throw new Error("Markdown exceeds the 128 KiB limit.");
    }
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER) {
      throw new Error("Invalid expected revision.");
    }
    const now = new Date().toISOString();
    const saved = expectedRevision === 0
      ? await this.db.prepare("INSERT INTO pkb_documents (project,kind,path,markdown,revision,updated_at) VALUES (?,?,?,?,1,?) " +
          "ON CONFLICT(project,kind,path) DO NOTHING RETURNING " + columns)
          .bind(key.project,key.kind,key.path,markdown,now).first<Document>()
      : await this.db.prepare("UPDATE pkb_documents SET markdown=?, updated_at=?, revision=revision+1 " +
          "WHERE project=? AND kind=? AND path=? AND revision=? RETURNING " + columns)
          .bind(markdown,now,key.project,key.kind,key.path,expectedRevision).first<Document>();
    if (!saved) throw new Error("Revision conflict. Reload before saving.");
    return saved;
  }

  /** Keyset pagination for project-scoped Markdown exports. No vault-wide route. */
  async exportPage(project: string, kind: DocumentKind, options: { after?: string; limit?: number } = {}) {
    checkScope(project, kind);
    const limit = options.limit ?? 10;
    if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw new Error("Export limit must be 1–10.");
    if (options.after !== undefined) check({ project, kind, path: options.after });
    const { results } = await this.db.prepare("SELECT " + columns + " FROM pkb_documents " +
      "WHERE project=? AND kind=? AND path>? ORDER BY path LIMIT ?").bind(project,kind,options.after??"",limit+1).all<Document>();
    return { documents: results.slice(0, limit), next: results.length > limit ? results[limit-1].path : null };
  }

  readRevision(key: DocumentKey, revision: number): Promise<Document | null> {
    check(key);
    if (!Number.isSafeInteger(revision) || revision < 1) throw new Error("Invalid revision.");
    return this.db.prepare("SELECT " + columns + " FROM pkb_document_revisions WHERE project=? AND kind=? AND path=? AND revision=?")
      .bind(key.project,key.kind,key.path,revision).first<Document>();
  }
}
