import type { DocumentDb } from "./d1-markdown.js";

export type GitHubSyncEnv = { DB: DocumentDb; PKB_GITHUB_REPOS?: string; PKB_GITHUB_TOKEN?: string };
export type GitHubCommit = { repository: string; sha: string; date: string; subject: string; url: string };
export type GitHubSyncResult = { status: "disabled" | "synced" | "partial" | "error"; repositories: number; inserted: number; failures: number; pending: number };
type Source = { project: string; repository: string; branch: string };
type State = { head_sha: string; scan_sha: string; next_page: number };
type Summary = Pick<GitHubCommit, "sha" | "date" | "subject">;
const pageSize = 30;
const maxPage = 1000;
const projectPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
const repositoryPattern = /^[a-z0-9](?:[a-z0-9-]{0,38})\/[a-z0-9._-]{1,100}$/;
const shaPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function githubSources(raw?: string): Source[] {
  if (!raw?.trim()) return [];
  if (raw.length > 8192) throw new Error("Invalid GitHub sync configuration");
  const data: unknown = JSON.parse(raw);
  if (!Array.isArray(data) || data.length > 8) throw new Error("Invalid GitHub sync configuration");
  const seen = new Set<string>();
  return data.map((value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid GitHub sync source");
    const item = value as Record<string, unknown>;
    if (Object.keys(item).some(key => !["project", "repository", "branch"].includes(key))) throw new Error("Invalid GitHub sync source");
    const {project} = item;
    const repository = typeof item.repository === "string" ? item.repository.toLowerCase() : "";
    const branch = item.branch === undefined ? "" : item.branch;
    const name = repository.split("/")[1];
    if (typeof project !== "string" || !projectPattern.test(project) || !repositoryPattern.test(repository) || name === "." || name === ".." || name?.endsWith(".git") ||
        typeof branch !== "string" || (branch && (!/^[A-Za-z0-9][A-Za-z0-9_./-]{0,119}$/.test(branch) || branch.includes("..") || branch.split("/").some(part => !part || part.startsWith(".") || part.endsWith(".") || part.endsWith(".lock"))))) throw new Error("Invalid GitHub sync source");
    const key = [project, repository, branch].join(":");
    if (seen.has(key)) throw new Error("Duplicate GitHub sync source");
    seen.add(key);
    return { project, repository, branch };
  });
}

function safeSubject(message: string): string {
  const first = message.split(/[\r\n\u0085\u2028\u2029]/, 1)[0].slice(0, 2000).normalize("NFKC");
  if (/\b(?:password|passwd|passphrase|secret|token|credential|api[ _-]?key|private[ _-]?key)s?\b|\bBearer\s|\b(?:gh[pousr]_|github_pat_|AKIA|ASIA|sk_live_|sk_test_|xox[baprs]-)|-----BEGIN/i.test(first)) return "[redacted commit subject]";
  return first.replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/(?:https?|ssh|git):\/\/[^\s]+/gi, "[link omitted]")
    .replace(/[^\s<>()@]+@[^\s<>()@]+/g, "[email omitted]")
    .replace(/\b[A-Za-z0-9_-]{24,}(?:\.[A-Za-z0-9_-]{12,})*/g, "[value omitted]")
    .replace(/\s+/g, " ").trim().slice(0, 160) || "[no commit subject]";
}

async function boundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("GitHub response has no body");
  const maxBytes = 4 * 1024 * 1024;
  let size = 0, text = "";
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > maxBytes) throw new Error("GitHub response is too large");
      text += decoder.decode(next.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch (error) { await reader.cancel().catch(() => undefined); throw error; }
  finally { reader.releaseLock(); }
}

async function fetchPage(fetcher: typeof fetch, source: Source, token: string | undefined, anchor: string, page: number): Promise<Summary[]> {
  const url = new URL("https://api.github.com/repos/" + source.repository + "/commits");
  url.searchParams.set("per_page", String(pageSize));
  url.searchParams.set("page", String(page));
  if (anchor || source.branch) url.searchParams.set("sha", anchor || source.branch);
  const headers: Record<string,string> = { Accept:"application/vnd.github+json", "X-GitHub-Api-Version":"2026-03-10", "User-Agent":"PKB-Worker" };
  if (token) headers.Authorization = "Bearer " + token;
  const response = await fetcher(url, { headers, redirect:"error", signal:AbortSignal.timeout(8000) });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 409 && !anchor) return [];
    throw new Error("GitHub commit request failed");
  }
  const data = await boundedJson(response);
  if (!Array.isArray(data) || data.length > pageSize) throw new Error("Invalid GitHub response");
  return data.map((item: unknown) => {
    const row = item as { sha?: unknown; commit?: { message?: unknown; committer?: { date?: unknown }; author?: {date?: unknown} } } | null;
    const sha = typeof row?.sha === "string" ? row.sha.toLowerCase() : "";
    const date = row?.commit?.committer?.date ?? row?.commit?.author?.date;
    const message = row?.commit?.message;
    if (!shaPattern.test(sha) || typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(date) || !Number.isFinite(Date.parse(date)) || typeof message !== "string") throw new Error("Invalid GitHub commit metadata");
    return { sha, date, subject: safeSubject(message) };
  });
}

async function insertPage(db: DocumentDb, source: Source, rows: Summary[]) {
  let inserted = 0;
  for (let start = 0; start < rows.length; start += 16) {
    const chunk = rows.slice(start, start+16);
    const values = chunk.map(() => "(?,?,?,?,?)").join(",");
    const args = chunk.flatMap(row => [source.project, source.repository, row.sha, row.date, row.subject]);
    const result = await db.prepare("INSERT INTO pkb_github_commits(project,repository,sha,date,subject) VALUES " + values +
      " ON CONFLICT(project,repository,sha) DO NOTHING RETURNING sha").bind(...args).all<{sha:string}>();
    inserted += result.results.length;
  }
  return inserted;
}

/** Poll at most one page for each configured source. Catch up on the immutable
 * snapshot in later invocations; never advance a checkpoint after a failed page. */
export async function syncGitHubCommits(env: GitHubSyncEnv, options: { fetcher?: typeof fetch } = {}): Promise<GitHubSyncResult> {
  let sources: Source[];
  const result: GitHubSyncResult = { status:"disabled", repositories:0, inserted:0, failures:0, pending:0 };
  try { sources = githubSources(env.PKB_GITHUB_REPOS); }
  catch { return { ...result, status:"error", failures:1 }; }
  if (!sources.length) return result;
  const token = env.PKB_GITHUB_TOKEN;
  if (token && (!/^[A-Za-z0-9_.-]{1,1024}$/.test(token))) return { ...result, status:"error", failures:1 };
  result.repositories = sources.length;
  const fetcher = options.fetcher ?? fetch;
  for (const source of sources) {
    const scope = [source.project,source.repository,source.branch];
    try {
      const previous = await env.DB.prepare("SELECT head_sha,scan_sha,next_page FROM pkb_github_sync_state WHERE project=? AND repository=? AND branch=?").bind(...scope).first<State>();
      const page = previous?.scan_sha ? previous.next_page : 1;
      const rows = await fetchPage(fetcher,source,token,previous?.scan_sha ?? "",page);
      const target = previous?.scan_sha || rows[0]?.sha;
      if (!target || (!previous?.scan_sha && target === previous?.head_sha)) continue;
      result.inserted += await insertPage(env.DB,source,rows);
      const pending = Boolean(previous && rows.length === pageSize && !rows.some(row => row.sha === previous.head_sha) && page < maxPage);
      if (pending) result.pending++;
      else if (previous && page === maxPage && rows.length === pageSize && !rows.some(row => row.sha === previous.head_sha)) result.failures++;
      const next = pending ? [previous!.head_sha, target, page+1] : [target,"",1];
      if (previous) {
        await env.DB.prepare("UPDATE pkb_github_sync_state SET head_sha=?,scan_sha=?,next_page=? WHERE project=? AND repository=? AND branch=? AND head_sha=? AND scan_sha=? AND next_page=?")
          .bind(...next,...scope,previous.head_sha,previous.scan_sha,previous.next_page).first();
      } else {
        await env.DB.prepare("INSERT INTO pkb_github_sync_state(project,repository,branch,head_sha,scan_sha,next_page) VALUES (?,?,?,?,?,?) ON CONFLICT(project,repository,branch) DO NOTHING")
          .bind(...scope,...next).first();
      }
    } catch { result.failures++; }
  }
  result.status = result.failures === sources.length ? "error" : result.failures || result.pending ? "partial" : "synced";
  return result;
}

export async function listGitHubCommits(db: DocumentDb, project: string): Promise<GitHubCommit[]> {
  if (!projectPattern.test(project)) throw new Error("Invalid project slug");
  const {results} = await db.prepare("SELECT repository,sha,date,subject FROM pkb_github_commits WHERE project=? ORDER BY date DESC,repository,sha LIMIT 60")
    .bind(project).all<Omit<GitHubCommit,"url">>();
  return results.map(row => ({ ...row, url: "https://github.com/" + row.repository + "/commit/" + row.sha }));
}
