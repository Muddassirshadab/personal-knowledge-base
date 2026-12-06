import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { open, rename, unlink, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

const agentNames = ['claude', 'codex', 'opencode'];
const hash = (s) => createHash('sha256').update(s).digest('hex');
async function loadOutbox(path) {
  let fd;
  try {
    fd = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const info = await fd.stat();
    if (!info.isFile() || info.size > 20000) throw new Error('Invalid outbox file.');
    const buf = Buffer.alloc(20001);
    let used = 0;
    while (used < buf.length) {
      const { bytesRead } = await fd.read(buf, used, buf.length - used, null);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used > 20000) throw new Error('Invalid outbox file.');
    return new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,used));
  } catch (e) { if (e?.code === 'ENOENT') return null; throw e; }
  finally { await fd?.close(); }
}

function checkoutMatches(root, repository) {
  if (!root || !isAbsolute(root)) return false;
  const gitEnv = {...process.env, GIT_OPTIONAL_LOCKS:'0'};
  for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR','GIT_INDEX_FILE','GIT_CONFIG_COUNT','GIT_CONFIG_PARAMETERS']) delete gitEnv[key];
  const r = spawnSync('git',['-C',root,'config','--local','--get','remote.origin.url'],{env:gitEnv,encoding:'utf8',timeout:2500,windowsHide:true});
  if (r.status!==0) return false;
  const remote=r.stdout.trim();
  const match=/^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([a-z0-9-]+\/[a-z0-9_.-]+?)(?:\.git)?$/i.exec(remote);
  return match?.[1].toLowerCase()===repository.toLowerCase();
}

/** Forward only the exact owner-configured draft. Never reads hook input, stdout, logs or transcripts. */
export async function submitDraft(agent, env = process.env, fetcher = fetch) {
  if (!agentNames.includes(agent)) throw new Error('Unknown agent.');
  if (env.PKB_AGENT_ENABLED !== '1') return 'disabled';
  const { PKB_AGENT_OUTBOX: path, PKB_AGENT_ROOT: root, PKB_AGENT_PROJECT: project, PKB_AGENT_REPO: repository, PKB_AGENT_ORIGIN: target, PKB_AGENT_TOKEN: token } = env;
  if (!path || !isAbsolute(path) || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(project ?? '') ||
      !/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(repository ?? '') || !/^[0-9a-f]{64}$/.test(token ?? ''))
    throw new Error('Incomplete agent hook configuration.');
  const url = new URL(target);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw new Error('Configure an exact HTTPS PKB origin.');
  if (!checkoutMatches(root,repository)) throw new Error('The trusted checkout does not match the configured GitHub repository.');
  const raw = await loadOutbox(path);
  if (!raw) return 'empty';
  const draft = JSON.parse(raw);
  if (!draft || draft.format !== 'pkb-capture-v1' || draft.project !== project ||
      typeof draft.title !== 'string' || typeof draft.markdown !== 'string' ||
      (draft.source !== undefined && typeof draft.source !== 'string')) throw new Error('Invalid capture draft.');
  const title = draft.title.trim();
  if (!title || title.length > 120 || /[\u0000-\u001f\u007f]/.test(title) || !draft.markdown.trim() || Buffer.byteLength(draft.markdown) > 12000)
    throw new Error('Draft too large or missing a title/summary.');
  let source;
  if (draft.source) {
    const parsed = new URL(draft.source);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.href.length > 800) throw new Error('Invalid source URL.');
    source=parsed.href;
  }
  const repo = repository.toLowerCase();
  const input = {project,repo,agent,title,markdown:draft.markdown,...(source ? {source} : {})};
  const event = hash(JSON.stringify(input));
  const receipt = path + '.pkb-sent';
  const marker = hash(url.origin + ':' + event);
  if (((await loadOutbox(receipt)) ?? '').trim() === marker) return 'already-sent';
  const r = await fetcher(new URL('/api/agent/capture',url), {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(10000),
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({...input,event}),
  });
  if (r.status !== 200 && r.status !== 201) throw new Error('Draft delivery failed ('+r.status+').');
  const result = await r.json();
  if (result?.received !== true || !/^[0-9a-f]{24}$/.test(result?.id ?? '')) throw new Error('Invalid capture response.');
  const tmp = receipt + '.' + randomUUID() + '.tmp';
  try { await writeFile(tmp,marker+'\n',{mode:0o600,flag:'wx'}); await rename(tmp,receipt); }
  finally { await unlink(tmp).catch(()=>{}); }
  return 'sent';
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await submitDraft(process.argv[2]); }
  catch { if (process.env.PKB_AGENT_QUIET !== '1') console.error('PKB capture was not sent; the outbox is unchanged.'); }
  if (process.argv[2] === 'codex') process.stdout.write('{}\n');
}
