#!/usr/bin/env node
// Copy only the explicitly selected Soul into a local, Git-ignored file.
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const start = '<!-- PKB-SOUL:BEGIN -->';
const finish = '<!-- PKB-SOUL:END -->';
const owner = '<!-- PKB-LOCAL-SOUL project=';
const projectPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
const localDir = '.pkb-local';

const layout = {
  claude: ['CLAUDE.md', 'claude-soul.md'],
  codex: ['AGENTS.md', 'agents-soul.md'],
  opencode: ['AGENTS.md', 'agents-soul.md'],
};

function regular(file, limit = 128 * 1024) {
  const s = lstatSync(file, { throwIfNoEntry: false });
  if (!s) return null;
  if (!s.isFile() || s.size > limit) throw new Error('Refusing to read a non-regular or oversized file.');
  return { text: readFileSync(file, 'utf8'), mode: s.mode & 0o777 };
}
function git(root, args) {
  const child = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore','pipe','pipe'] });
  if (child.error) throw new Error('Git is required to verify the private Soul will stay outside commits.');
  return child;
}
function requireIgnored(root, path) {
  const inside = git(root, ['rev-parse', '--is-inside-work-tree']);
  if (inside.status !== 0 && /not a git repository/i.test(inside.stderr || '')) return;
  if (inside.status !== 0 || inside.stdout.trim() !== 'true')
    throw new Error('Unable to verify the project Git worktree.');
  const tracked = git(root, ['ls-files', '--', path]);
  if (tracked.status !== 0 || tracked.stdout.trim()) throw new Error('The Soul file is tracked or could not be checked.');
  if (git(root, ['check-ignore', '-q', '--no-index', '--', path]).status !== 0)
    throw new Error('Add .pkb-local/ to your local Git exclude before applying a private Soul.');
}
function atomic(file, data, mode) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, data, { flag: 'wx', mode });
    renameSync(tmp, file);
  } finally {
    if (lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp);
  }
}
function instructions(old, block) {
  const a = old.indexOf(start), b = old.indexOf(finish);
  if (a < 0 && b < 0) return block ? old + (old && !old.endsWith('\n') ? '\n\n' : old ? '\n' : '') + block + '\n' : old;
  if (a < 0 || b < a || old.indexOf(start,a+start.length)>=0 || old.indexOf(finish,b+finish.length)>=0)
    throw new Error('The existing managed block is malformed; leave the file unchanged.');
  const begin = a===0 ? '' : old[a-1];
  const end = old[b+finish.length] || '';
  if ((begin && begin!=='\n') || (end && end!=='\n' && end!=='\r'))
    throw new Error('The existing managed markers must be on their own lines.');
  const tail = b+finish.length;
  if (block) {
    const eol = old.includes('\r\n') ? '\r\n' : '\n';
    return old.slice(0,a) + block.replace(/\n/g,eol) + old.slice(tail);
  }
  const step = old.slice(tail,tail+2)==='\r\n' ? 2 : old[tail]==='\n' ? 1 : 0;
  return old.slice(0,a) + old.slice(tail+step);
}
function packetSoul(file, project, selected) {
  const packet = JSON.parse(regular(file, 400 * 1024)?.text || 'null');
  if (packet?.format !== 'pkb-handoff-v1' || packet.project !== project || !Array.isArray(packet.documents))
    throw new Error('Choose a handoff export for this exact project.');
  const souls = packet.documents.filter(d => d?.kind === 'soul' && (!selected || d.path === selected));
  if (souls.length !== 1) throw new Error('The handoff must include exactly one selected Soul.');
  const { path, revision, markdown } = souls[0];
  if (typeof path !== 'string' || !path.endsWith('.md') || /[\r\n\x00-\x1f]/.test(path) ||
      !Number.isSafeInteger(revision) || revision < 1 || typeof markdown !== 'string' ||
      !markdown.trim() || Buffer.byteLength(markdown) > 8192)
    throw new Error('Invalid Soul metadata or rules exceeding the 8 KiB install limit.');
  return { markdown, revision };
}
export function installSoul({ root, agent, project, packet, selected, remove = false, dryRun = false }) {
  if (!Object.hasOwn(layout, agent) || !projectPattern.test(project || '')) throw new Error('Supply a supported agent and a valid project slug.');
  if (!root || (!remove && !packet)) throw new Error('Supply --root and a handoff --packet, or use --remove.');
  root = realpathSync(root);
  const [filename, localName] = layout[agent];
  if (agent === 'codex' && !remove && lstatSync(join(root,'AGENTS.override.md'),{throwIfNoEntry:false}))
    throw new Error('AGENTS.override.md takes precedence; review that file before installing the Soul.');
  const relative = localDir + '/' + localName, dir = join(root,localDir);
  const dirStatus = lstatSync(dir,{throwIfNoEntry:false});
  if (dirStatus && !dirStatus.isDirectory()) throw new Error('Refusing a symlink or non-directory for private Souls.');
  const target = join(root,filename), local = join(root,relative);
  const old = regular(target);
  const rules = regular(local);
  if (rules && !rules.text.startsWith(owner+project+' -->\n')) throw new Error('A different project or unmanaged file occupies this agent Soul path.');
  const packetData = remove ? null : packetSoul(packet,project,selected);
  const block = packetData ? [start,
    '## Project Soul (PKB)',
    agent==='claude' ? '@'+relative : 'Read `'+relative+'` at the start of work in this project and apply its rules within your existing instruction hierarchy.',
    finish,
  ].join('\n') : '';
  const updated = instructions(old?.text||'',block);
  if (!remove) requireIgnored(root,relative);
  if (dryRun) return {file:filename,revision:packetData?.revision,action:remove?'remove':'install',changed:true};
  if (!remove) {
    mkdirSync(dir,{mode:0o700,recursive:true});
    const body=owner+project+' -->\n'+packetData.markdown.trimEnd()+'\n';
    if (body!==rules?.text) atomic(local,body,0o600);
  }
  if (updated !== (old?.text||'')) atomic(target,updated,old?.mode??0o644);
  if (remove && rules) unlinkSync(local);
  return {file:filename,revision:packetData?.revision,action:remove?'removed':'installed'};
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const opts = {};
    const switches = new Set(['--remove','--dry-run']);
    const fields = {'--root':'root','--agent':'agent','--project':'project','--packet':'packet','--soul':'selected'};
    for(let i=2;i<process.argv.length;i++){
      const arg=process.argv[i];
      if(switches.has(arg))opts[arg==='--remove'?'remove':'dryRun']=true;
      else if(Object.hasOwn(fields,arg) && process.argv[i+1] && !process.argv[i+1].startsWith('--'))opts[fields[arg]]=process.argv[++i];
      else throw new Error('Usage: node install-soul.mjs --root DIR --project SLUG --agent claude|codex|opencode --packet FILE [--soul PATH] [--dry-run], or --remove');
    }
    const {file,revision,action}=installSoul(opts);
    console.log(action+' '+file+(revision?' (Soul revision '+revision+')':''));
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid handoff JSON.' : error.message);
    process.exitCode=1;
  }
}
