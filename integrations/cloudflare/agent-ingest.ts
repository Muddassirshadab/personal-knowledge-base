import type { DocumentDb } from './d1-markdown.js';

const projectPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
const repoPattern = /^[a-z0-9](?:[a-z0-9-]{0,38})\/[a-z0-9_.-]{1,100}$/i;
const hex64 = /^[0-9a-f]{64}$/;
const eventPattern = /^[A-Za-z0-9._:-]{1,128}$/;
const agents = ['claude', 'codex', 'opencode'] as const;
type Agent = (typeof agents)[number];
type Grant = { project: string; repo: string; agent: Agent; sha256: string };
export type AgentIngestEnv = { DB: DocumentDb; PKB_AGENT_KEYS?: string };
const enc = new TextEncoder();
const agent = (value: unknown): value is Agent => typeof value === 'string' && (agents as readonly string[]).includes(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const reply = (body: object, status: number) => Response.json(body, {status, headers: {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'}});
const error = (status: number, message: string) => reply({error: message}, status);

async function digest(value: string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(value))), n => n.toString(16).padStart(2, '0')).join('');
}
function equal(a: string, b: string) {
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function grants(config?: string): Grant[] {
  if (!config || config.length > 16384) return [];
  try {
    const value: unknown = JSON.parse(config);
    if (!Array.isArray(value) || value.length > 64) return [];
    const out: Grant[] = [];
    const hashes = new Set<string>();
    for (const row of value) {
      if (!record(row) || typeof row.project !== 'string' || !projectPattern.test(row.project) || !agent(row.agent) ||
          typeof row.repo !== 'string' || !repoPattern.test(row.repo) ||
          typeof row.sha256 !== 'string' || !hex64.test(row.sha256) || hashes.has(row.sha256)) return [];
      hashes.add(row.sha256);
      out.push({project: row.project, repo: row.repo.toLowerCase(), agent: row.agent, sha256: row.sha256});
    }
    return out;
  } catch { return []; }
}
async function readPacket(request: Request): Promise<unknown> {
  if (Number(request.headers.get('Content-Length')) > 24000) return undefined;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder('utf-8', {fatal:true});
  try {
    let bytes = 0, text = '';
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 24000) { await reader.cancel(); return undefined; }
      text += decoder.decode(chunk.value, {stream:true});
    }
    return JSON.parse(text + decoder.decode());
  } catch { return null; }
  finally { reader.releaseLock(); }
}
function sourceUrl(value: string) {
  if (!value) return '';
  if (value.length > 800 || /[\s<>]/.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && url.href.length <= 800 ? url.href : null;
  } catch { return null; }
}

/** Write-only capture endpoint. Never uses an owner cookie or promotes drafts. */
export async function handleAgentIngest(request: Request, env: AgentIngestEnv): Promise<Response> {
  if (new URL(request.url).pathname !== '/api/agent/capture') return error(404, 'Not found.');
  if (request.method !== 'POST') return error(405, 'Method not allowed.');
  const allowed = grants(env.PKB_AGENT_KEYS);
  if (!allowed.length) return error(404, 'Agent capture is not enabled.');
  const token = /^Bearer ([0-9a-f]{64})$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!token || !hex64.test(token)) return error(401, 'Missing or invalid agent authorization.');
  const sha = await digest(token);
  let grant: Grant | undefined;
  for (const row of allowed) if (equal(row.sha256, sha)) grant = row;
  if (!grant) return error(401, 'Missing or invalid agent authorization.');
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') ?? '')) return error(415, 'Expected JSON.');
  const packet = await readPacket(request);
  if (packet === undefined) return error(413, 'Agent packet is too large.');
  if (!record(packet) || Object.keys(packet).some(k => !['project','repo','agent','event','title','markdown','source'].includes(k)) ||
      typeof packet.project !== 'string' || !projectPattern.test(packet.project) || typeof packet.repo !== 'string' ||
      !repoPattern.test(packet.repo) || !agent(packet.agent) || typeof packet.event !== 'string' || !eventPattern.test(packet.event) ||
      typeof packet.title !== 'string' || typeof packet.markdown !== 'string' ||
      (packet.source !== undefined && typeof packet.source !== 'string')) return error(400, 'Invalid agent packet.');
  const repo = packet.repo.toLowerCase();
  if (packet.project !== grant.project || repo !== grant.repo || packet.agent !== grant.agent) return error(403, 'Agent authorization does not cover this project, repository, or agent.');
  const title = packet.title.trim();
  const source = sourceUrl(typeof packet.source === 'string' ? packet.source.trim() : '');
  if (!title || title.length > 120 || /[\u0000-\u001f\u007f]/.test(title) || !packet.markdown.trim() ||
      enc.encode(packet.markdown).byteLength > 12000 || source === null) return error(400, 'Invalid draft title, summary, or source.');
  const id = (await digest(JSON.stringify(['pkb-agent-v1', grant.project, repo, grant.agent, packet.event]))).slice(0,24);
  const body = 'Captured by: ' + grant.agent + '\nRepository: ' + repo + '\n\n' + packet.markdown;
  try {
    const inserted = await env.DB.prepare('INSERT INTO pkb_capture_drafts(project,id,title,body,source,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(project,id) DO NOTHING RETURNING id')
      .bind(grant.project,id,title,body,source,new Date().toISOString()).first<{id:string}>();
    if (inserted) return reply({id, received:true, duplicate:false}, 201);
    const prior = await env.DB.prepare('SELECT title,body,source FROM pkb_capture_drafts WHERE project=? AND id=?')
      .bind(grant.project,id).first<{title:string;body:string;source:string}>();
    if (prior?.title === title && prior.body === body && prior.source === source) return reply({id, received:true, duplicate:true}, 200);
    return error(409, 'Capture event already exists with different data.');
  } catch { return error(503, 'Capture inbox is temporarily unavailable.'); }
}
