import { D1MarkdownStore, type DocumentDb, type Document, type DocumentKind } from "./d1-markdown.js";
import { handleAgentIngest } from "./agent-ingest.js";
import { GRAPH_INTERACTION_JS } from "./graph-interaction.js";
import { syncGitHubCommits, listGitHubCommits } from "./github-sync.js";

export type Env = {
  DB: DocumentDb;
  PKB_ORIGIN: string;
  PKB_SETUP_HASH: string;
  PKB_SETUP_UNTIL: string;
  PKB_AGENT_KEYS?: string;
  PKB_GITHUB_REPOS?: string;
  PKB_GITHUB_TOKEN?: string;
};

const cookieName = "__Host-pkb";
const ttl = 8 * 60 * 60;
const minPasswordCharacters = 15;
const maxPasswordCharacters = 256;
const passwordLengthOK = (value: string) => {
  const count = [...value].length;
  return count >= minPasswordCharacters && count <= maxPasswordCharacters;
};
const encoder = new TextEncoder();
const hex = (bytes: Uint8Array) => [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const digest = async (text: string) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text))));
const seconds = () => Math.floor(Date.now() / 1000);
const equal = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};
const kindName: Record<DocumentKind, string> = {note:"Notes",memory:"Memory",soul:"Souls"};
const headers = {
  "Cache-Control":"no-store",
  "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  // With no-referrer, browsers can send Origin: null on same-origin form POSTs.
  // Keep same-origin forms working without leaking a referrer across sites.
  "X-Content-Type-Options":"nosniff", "X-Frame-Options":"DENY", "Referrer-Policy":"same-origin",
};
function respond(body: BodyInit | null, status = 200, extra: Record<string,string> = {}) {
  return new Response(body, {status, headers:{...headers,...extra}});
}
function json(value: unknown, status = 200) {
  return respond(JSON.stringify(value),status,{"Content-Type":"application/json; charset=utf-8"});
}
const escape = (s: string) => s.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c] ?? c));
function go(location: string, cookie?: string) { return respond(null,303,{Location:location,...(cookie?{"Set-Cookie":cookie}:{})}); }
function makeCookie(token: string, age = ttl) {
  return cookieName+"="+token+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age="+age;
}
function getToken(r: Request) { return (r.headers.get("cookie")??"").split(/;\s*/).find(c=>c.startsWith(cookieName+"="))?.slice(cookieName.length+1)??""; }

async function passwordVerifier(password: string,salt: string) {
  const material = await crypto.subtle.importKey("raw",encoder.encode(password),"PBKDF2",false,["deriveBits"]);
  return hex(new Uint8Array(await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",iterations:100000,salt:encoder.encode(salt)},material,256)));
}
function owner(db: DocumentDb) {
  return db.prepare("SELECT salt, verifier FROM pkb_owner WHERE id=1").first<{salt:string;verifier:string}>();
}
async function valid(r:Request,db:DocumentDb) {
  const t=getToken(r);
  return /^[a-f0-9]{64}$/.test(t) && Boolean(await db.prepare("SELECT expires_at FROM pkb_sessions WHERE token_hash=? AND expires_at>?").bind(await digest(t),seconds()).first());
}
async function loginSession(db:DocumentDb) {
  const t=random(), now=seconds();
  await db.prepare("DELETE FROM pkb_sessions WHERE expires_at<=?").bind(now).all();
  await db.prepare("INSERT INTO pkb_sessions(token_hash,expires_at) VALUES(?,?)").bind(await digest(t),now+ttl).all();
  return go("/workspace",makeCookie(t));
}
async function allowAttempt(db:DocumentDb) {
  const now=seconds(), threshold=now-300;
  return Boolean(await db.prepare("INSERT INTO pkb_signin_limit (id,started_at,hits) VALUES(1,?,1) "+
    "ON CONFLICT(id) DO UPDATE SET started_at=CASE WHEN started_at<=? THEN excluded.started_at ELSE started_at END, "+
    "hits=CASE WHEN started_at<=? THEN 1 ELSE hits+1 END WHERE started_at<=? OR hits<8 RETURNING hits")
    .bind(now,threshold,threshold,threshold).first());
}
async function form(r:Request) {
  if (!(r.headers.get("content-type")??"").startsWith("application/x-www-form-urlencoded") || !r.body) throw new Error("Unsupported form.");
  const reader=r.body.getReader(), decoder=new TextDecoder(); let bytes=0, text="";
  try {
    for(;;){const data=await reader.read();if(data.done)break;bytes+=data.value.length;if(bytes>410000){await reader.cancel();throw new Error("Form is too large.");}text+=decoder.decode(data.value,{stream:true});}
    return new URLSearchParams(text+decoder.decode());
  } finally {reader.releaseLock();}
}
function page(title:string,body:string,status=200,graphAssets=false) {
  return respond(`<!doctype html><html lang="en"><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${escape(title)} · PKB</title><style>
:root{color-scheme:dark;--bg:#08111e;--card:#101d2f;--edge:#2b4357;--text:#f1f7ff;--muted:#b4c6d8;--link:#7fe5ca}*{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse at 78% 0,#123a40 0,transparent 35rem),var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif}main{max-width:1120px;margin:auto;padding:clamp(18px,5vw,54px)}h1{font-size:clamp(32px,7vw,60px);letter-spacing:-.055em;margin:0}h2{font-size:1.15rem}p{margin:.5em 0}.eyebrow{color:var(--link);letter-spacing:.16em;font-size:.71rem;font-weight:750;text-transform:uppercase}.muted{color:var(--muted)}a{color:var(--link)}nav,.row,.toolbar{display:flex;flex-wrap:wrap;gap:10px;align-items:center}nav{margin:20px 0}.chip,button{background:#183744;color:var(--text);text-decoration:none;padding:8px 12px;border:1px solid var(--edge);border-radius:10px;font:inherit}button{cursor:pointer}a:focus-visible,button:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid var(--link);outline-offset:3px}.grid{display:grid;grid-template-columns:minmax(180px,1fr) minmax(0,2fr);gap:14px}.panel{border:1px solid var(--edge);border-radius:18px;background:var(--card);padding:clamp(12px,3vw,22px);min-width:0}.login{max-width:480px;margin:12vh auto 0}label{display:grid;gap:5px;margin:.6em 0}input,textarea,select{background:#081522;color:var(--text);border:1px solid var(--edge);border-radius:8px;padding:9px;font:inherit;max-width:100%;width:100%}textarea{font-family:ui-monospace,monospace;min-height:13rem}ul{padding-left:20px}.docs li{padding:4px 0;overflow-wrap:anywhere} .projects{background:#102433;padding:12px;border:1px solid var(--edge);border-radius:14px;margin:15px 0}.projects nav{margin:7px 0 0}.chip[aria-current=page]{border-color:var(--link);background:#235052}.reading{overflow-wrap:anywhere;margin:14px 0}.reading h3,.reading h4{margin:1em 0 .2em}.reading .line{margin:4px 0}.reading li{margin-bottom:4px}details summary{cursor:pointer;color:var(--link);margin:10px 0}code{font-family:monospace;color:#a8eadb}pre{white-space:pre-wrap;overflow-wrap:anywhere}.spacer{flex:1}.error{color:#ffb6a7}@media(max-width:680px){.grid{grid-template-columns:1fr}.login{margin-top:3vh}}
.map-root{margin:22px auto 0;text-align:center;width:fit-content;max-width:100%;overflow-wrap:anywhere;padding:10px 20px;border:1px solid var(--link);border-radius:14px;background:#123439;font-weight:750}.map-branches{position:relative;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;padding-top:28px}.map-branches:before{content:"";position:absolute;left:16%;right:16%;top:14px;height:1px;background:var(--edge)}.map-branches:after{content:"";position:absolute;left:50%;top:0;height:14px;border-left:1px solid var(--edge)}.map-group{position:relative}.map-group:before{content:"";position:absolute;left:50%;top:-14px;height:13px;border-left:1px solid var(--edge)}.map-group h2{margin:0 0 9px;display:flex;justify-content:space-between;gap:8px}.map-docs{list-style:none;padding-left:10px;border-left:1px solid var(--edge);max-height:52vh;overflow:auto;margin:0}.map-docs li+li{margin-top:5px}.map-docs a{display:block;overflow-wrap:anywhere;padding:9px 8px;background:#0c1828;border-radius:7px;text-decoration:none;min-height:44px}.map-group.memory a{color:#a5d5ff}.map-group.soul a{color:#e6c4ff}@media(max-width:680px){.map-root{margin-left:0}.map-branches{grid-template-columns:1fr;padding-left:15px;padding-top:14px;border-left:1px solid var(--edge)}.map-branches:before,.map-branches:after{display:none}.map-group:before{left:-16px;top:24px;width:15px;height:0;border-left:0;border-top:1px solid var(--edge)}.map-docs{max-height:45vh}}
.note-canvas{overflow:auto;max-width:100%;border:1px solid var(--edge);border-radius:14px;background:#081422;margin-top:12px}.note-svg{display:block;min-width:510px;height:auto;max-width:none}.note-svg line{stroke:#70a9b3;stroke-width:1.2;opacity:.64}.note-svg circle{fill:#204357;stroke:var(--link);stroke-width:1.5}.note-svg text{font:13px system-ui;fill:var(--text);paint-order:stroke;stroke:#081422;stroke-width:4px;stroke-linejoin:round}.note-svg a:focus circle,.note-svg a:hover circle{fill:#3b786e;stroke-width:3}
</style>${graphAssets?'<script src="/assets/graph.js" defer></script>':""}</head><body><main>${body}</main></body></html>`,status,{"Content-Type":"text/html; charset=utf-8",...(graphAssets?{"Content-Security-Policy":headers["Content-Security-Policy"]+"; script-src 'self'"}:{})});
}
function loginPage(setup:boolean, error="") {
  return page(setup?"Owner setup":"Sign in",`<section class=panel style="max-width:490px;margin:10vh auto"><p class=eyebrow>Personal Knowledge Base</p><h1>${setup?"Owner setup":"Sign in"}</h1><p class=muted>Private PKB workspace on Cloudflare.</p>${error?`<p role=alert class=error>${escape(error)}</p>`:""}<form method=post action="/auth/${setup?"setup":"login"}">${setup?'<label>One-time setup code<input name=code required autocomplete=off autocapitalize=none spellcheck=false maxlength=64></label>':""}<label>${setup?"Choose a password (15+ characters; spaces are fine)":"Owner password"}<input name=password type=password required maxlength=256 autocomplete="${setup?"new-password":"current-password"}"></label><button>${setup?"Create owner login":"Sign in"}</button></form></section>`);
}
function project(s:string) { return /^[a-z0-9][a-z0-9-]{0,63}$/.test(s); }
function kind(s:string): s is DocumentKind { return s==="note" || s==="memory" || s==="soul"; }
function historyUrl(p:string,k:DocumentKind,path:string,revision:number) { return "/revision?"+new URLSearchParams({project:p,kind:k,path,revision:String(revision)}); }
function workspaceUrl(project:string,kind:DocumentKind,doc?:string) {
  const q=new URLSearchParams({project,kind}); if(doc)q.set("path",doc); return "/workspace?"+q;
}
const hidden = (name:string,value:string) => `<input type=hidden name="${name}" value="${escape(value)}">`;
function title(doc:Pick<Document,"path"|"markdown">) {return doc.markdown.match(/^#\s+(.+)$/m)?.[1].slice(0,100)??doc.path;}
// Portable vault links are project-root relative. Heading and alias suffixes
// affect display, not document identity; path casing is preserved.
function wikiTarget(raw: string) {
  const [ref, label] = raw.split("|", 2);
  const target = ref.split("#", 1)[0].trim().replace(/^\//, "");
  if (!target || /[\\:\u0000-\u001f\u007f]/.test(target) ||
      target.split("/").some(part => !part || part.startsWith(".") || part !== part.trim())) return null;
  const path = target.endsWith(".md") ? target : target + ".md";
  if (path.length > 240) return null;
  return {path, label: label?.trim() || target};
}
function wikiLinks(markdown: string) {
  const targets = new Set<string>();
  let fence = "";
  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^\s{0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = "";
      continue;
    }
    if (fence || /^(?: {4}|\t)/.test(line)) continue;
    const visible = line.replace(/(\x60+).*?\1/g, "").replace(/\\\[\[/g, "");
    for (const match of visible.matchAll(/\[\[([^\]\n]{1,240})\]\]/g)) {
      const target = wikiTarget(match[1]);
      if (target) targets.add(target.path);
    }
  }
  return targets;
}
async function backlinks(env: Env, p: string, selected: string) {
  // Bounded until a durable project link index is available. Match the literal
  // stem in SQL before transferring Markdown; confirm actual wiki syntax here.
  const stem = selected.slice(0, -3);
  const {results} = await env.DB.prepare(
    "SELECT path, substr(markdown,1,32768) AS markdown, length(markdown)>32768 AS clipped FROM pkb_documents "+
    "WHERE project=? AND kind='note' AND path<>? AND instr(markdown,'[[')>0 AND instr(markdown,?)>0 ORDER BY path LIMIT 65"
  ).bind(p,selected,stem).all<{path:string;markdown:string;clipped:number}>();
  const matched = results.slice(0,64).filter(doc => wikiLinks(doc.markdown).has(selected));
  const partial = results.length > 64 || results.some(doc => doc.clipped);
  return {matched,partial};
}

function linkList(project:string, docs:Pick<Document,"path"|"markdown">[]) {
  const known=new Set(docs.map(n=>n.path));
  const groups=new Map<string,string[]>();
  for(const d of docs) {
    const targets=[...wikiLinks(d.markdown)].filter(path=>known.has(path)&&path!==d.path);
    if(targets.length) groups.set(d.path,targets);
  }
  return groups.size?`<ul>${[...groups].map(([a,bs])=>`<li><a href="${escape(workspaceUrl(project,"note",a))}">${escape(a)}</a> → ${bs.map(b=>`<a href="${escape(workspaceUrl(project,"note",b))}">${escape(b)}</a>`).join(", ")}</li>`).join("")}</ul>`:"<p class=muted>No links found on this page. Use [[note-path]] in Markdown.</p>";
}
function inlineMarkdown(line: string, p: string) {
  const patterns = /\[\[([^\]\n]{1,240})\]\]|\[([^\]\n]{1,180})\]\((https:\/\/[^\s)<>]{1,500})\)|`([^`\n]{1,220})`|\*\*([^*\n]{1,220})\*\*/g;
  let output = "", end = 0;
  for (const match of line.matchAll(patterns)) {
    output += escape(line.slice(end, match.index));
    end = (match.index ?? 0) + match[0].length;
    if (match[1]) {
      const target = wikiTarget(match[1]);
      output += target ? `<a href="${escape(workspaceUrl(p,"note",target.path))}">${escape(target.label)}</a>` : escape(match[0]);
    } else if (match[2]) {
      try {
        const url = new URL(match[3]);
        output += url.protocol === "https:" && !url.username && !url.password
          ? `<a href="${escape(url.href)}" rel="noreferrer">${escape(match[2])}</a>` : escape(match[0]);
      } catch { output += escape(match[0]); }
    } else if (match[4]) output += "<code>" + escape(match[4]) + "</code>";
    else output += "<strong>" + escape(match[5]) + "</strong>";
  }
  return output + escape(line.slice(end));
}

function markdownPreview(value: string, p: string) {
  const out: string[] = [];
  let list = false;
  for (const line of value.slice(0, 65000).split(/\r?\n/)) {
    const bullet = /^[-*] (.*)$/.exec(line);
    if (bullet) {
      if (!list) { out.push("<ul>"); list = true; }
      out.push("<li>" + inlineMarkdown(bullet[1], p) + "</li>");
    } else {
      if (list) { out.push("</ul>"); list = false; }
      const heading = /^#{1,6} (.*)$/.exec(line);
      if (heading) out.push("<h3>" + inlineMarkdown(heading[1], p) + "</h3>");
      else if (line.trim()) out.push('<p class="line">' + inlineMarkdown(line, p) + "</p>");
    }
  }
  if (list) out.push("</ul>");
  if (value.length > 65000) out.push('<p class="muted">Preview shortened. Download Markdown to read the rest.</p>');
  return out.join("");
}

function graphUrl(p: string) { return "/graph?" + new URLSearchParams({project:p}); }


type GraphNote = Pick<Document,"path"|"markdown">;
type GraphEdge = { source:string; target:string };
function noteMap(p:string, notes:GraphNote[], edges:GraphEdge[], filter:string, zoom:number) {
  const find = filter.toLowerCase();
  const matches=notes.filter(n=>!find || (n.path+" "+title(n)).toLowerCase().includes(find));
  const candidates=new Set(matches.map(n=>n.path));
  const visibleLinks=edges.filter(e=>candidates.has(e.source)&&candidates.has(e.target));
  const linked=new Set(visibleLinks.flatMap(e=>[e.source,e.target]));
  const shown=[...matches.filter(n=>linked.has(n.path)),...matches.filter(n=>!linked.has(n.path))].slice(0,22);
  const points=new Map(shown.map((d,i)=>{
    const a=i*2*Math.PI/shown.length-Math.PI/2;
    const deg=shown.length===1 ? {x:350,y:214} :
      {x:Math.round(350+255*Math.cos(a)),y:Math.round(208+147*Math.sin(a))};
    return [d.path,deg];
  }));
  const segments=visibleLinks.flatMap(({source,target})=>{
    const a=points.get(source), b=points.get(target);
    return a&&b ? [`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>`] : [];
  }).join("");
  const nodes=shown.map(n=>{
    const xy=points.get(n.path)!;
    const label=title(n);
    const short=Array.from(label);
    const caption=short.length>20?short.slice(0,19).join("")+"…":label;
    return `<a href="${escape(workspaceUrl(p,"note",n.path))}" aria-label="${escape(label)}" transform="translate(${xy.x} ${xy.y})"><title>${escape(label)}</title><circle r="17"/><text y="31" text-anchor="middle">${escape(caption)}</text></a>`;
  }).join("");
  const setZoom=(n:number)=>graphUrl(p)+"&"+new URLSearchParams({zoom:String(n),...(filter?{q:filter}:{})});
  const controls=`<div class=toolbar><form method=get action=/graph class=row>${hidden("project",p)}${hidden("zoom",String(zoom))}<label>Filter notes<input name=q type=search value="${escape(filter)}" maxlength=100></label><button>Filter</button>${filter?`<a href="${escape(graphUrl(p))}">Clear filter</a>`:""}</form>
  <div class=row aria-label="Graph zoom">${[1,1.4,2].map(n=>`<a class=chip href="${escape(setZoom(n))}"${n===zoom?' aria-current="page"':""}>${Math.round(n*100)}%</a>`).join("")}</div></div>`;
  const diagram=shown.length?`<div class=note-canvas data-pkb-interactive-graph tabindex=0 aria-label="Scrollable note graph"><svg class="note-svg" style="width:${Math.round(zoom*100)}%" viewBox="0 0 700 420" role="group" aria-label="Notes and their links"><g aria-hidden=true>${segments}</g>${nodes}</svg></div><p class=muted>Showing ${shown.length} of ${matches.length} matches. Tap a node to open its note.${matches.length>shown.length?" Filter to see more specific notes.":""}</p>`:'<p class=muted>No notes match this filter.</p>';
  return `<section class=panel style="margin-top:18px"><h2>Note network</h2>${controls}${diagram}</section>`;
}

async function graph(env: Env, url: URL) {
  const p = url.searchParams.get("project") ?? "personal";
  if (!project(p)) return respond("Invalid project.", 400);
  const kinds = Object.keys(kindName) as DocumentKind[];
  const groups = await Promise.all(kinds.map(async k => {
    const [page, count] = await Promise.all([
      env.DB.prepare("SELECT kind, path, substr(markdown,1,?) AS markdown FROM pkb_documents WHERE project=? AND kind=? ORDER BY path LIMIT 81").bind(k === "note" ? 16384 : 256,p,k).all<Pick<Document,"kind"|"path"|"markdown">>(),
      env.DB.prepare("SELECT count(*) AS total FROM pkb_documents WHERE project=? AND kind=?").bind(p,k).first<{total:number}>(),
    ]);
    return { k, docs:page.results.slice(0,80), total:count?.total ?? page.results.length };
  }));
  const notes = groups.find(g => g.k === "note")?.docs ?? [];
  const welcome = notes.find(d => d.path === "start-here.md");
  const name = welcome?.markdown.match(/^# ([^\r\n]+)/)?.[1].slice(0,100) ?? p;
  const back = workspaceUrl(p,"note",welcome?.path);
  const byPath = new Map(notes.map(d => [d.path,d]));
  const docLink = (d:Pick<Document,"kind"|"path"|"markdown">) => {
    const label = d.markdown.match(/^#\s+(.+)$/m)?.[1].slice(0,100) ?? d.path;
    return '<a href="' + escape(workspaceUrl(p,d.kind,d.path)) + '">' + escape(label) + '</a>';
  };
  const links: string[] = [];
  const edges: GraphEdge[] = [];
  outer: for (const note of notes) {
    for (const path of wikiLinks(note.markdown)) {
      const target = byPath.get(path);
      if (target && target.path !== note.path) {
        edges.push({source:note.path,target:target.path});
        links.push("<li>"+docLink(note)+' <span aria-label="links to">→</span> '+docLink(target)+"</li>");
        if (links.length === 100) break outer;
      }
    }
  }
  const filter=(url.searchParams.get("q")??"").trim().slice(0,100);
  const askedZoom=Number(url.searchParams.get("zoom"));
  const zoom=askedZoom===1.4||askedZoom===2?askedZoom:1;
  const columns = groups.map(({k,docs,total}) => `<section class="panel map-group ${k}"><h2><a href="${escape(workspaceUrl(p,k))}">${kindName[k]}</a> <span class=muted>${total}</span></h2>${docs.length ? '<ul class=map-docs>'+docs.map(d=>"<li>"+docLink(d)+"</li>").join("")+"</ul>" : '<p class=muted>No documents yet.</p>'}${total>docs.length ? '<p class=muted>Showing the first 80. Open this section for the rest.</p>' : ""}</section>`).join("");
  return page("Project graph", `<p class=eyebrow>PKB / Cloudflare workspace</p><nav aria-label="Graph navigation"><a class=chip href="${escape(back)}">← Workspace</a></nav><h1>Project graph</h1><p class=muted>Tap a document to open it. The branches show where each document belongs.</p>
  <div class=map-root>${escape(name)}</div><div class=map-branches aria-label="Project document map">${columns}</div>
  ${noteMap(p,notes,edges,filter,zoom)}
  <section class=panel style="margin-top:18px"><h2>Links between notes</h2><p class=muted>These arrows come from explicit wiki links in the shown notes (scanned up to their first 16,384 characters), not inferred dependencies.</p>${links.length?"<ul class=docs>"+links.join("")+"</ul>":'<p class=muted>No linked notes found in this view. Add a link like <code>[[note-path]]</code> in Markdown.</p>'}${links.length === 100 ? '<p class=muted>Showing the first 100 links.</p>' : ""}</section>`,200,true);
}


const captureUrl = (p:string) => "/capture?"+new URLSearchParams({project:p});
type CaptureDraft = {id:string;title:string;body:string;source:string;created_at:string};
function captureSource(raw:string) {
  if (!raw) return "";
  if (raw.length>800 || /[\s<>]/.test(raw)) return null;
  try {
    const url=new URL(raw);
    return url.protocol==="https:"&&!url.username&&!url.password&&url.href.length<=800 ? url.href : null;
  } catch { return null; }
}

function capturedFields(form:URLSearchParams,p:string) {
  let title=form.get("title")??"", body=form.get("body")??"", source=form.get("source")??"";
  const raw=form.get("packet");
  if(raw!==null) {
    if(!raw.trim()||encoder.encode(raw).length>32000) return null;
    try {
      const packet=JSON.parse(raw);
      if(!packet || packet.format!=="pkb-capture-v1" || packet.project!==p ||
         typeof packet.title!=="string" || typeof packet.markdown!=="string" ||
         (packet.source!==undefined && typeof packet.source!=="string")) return null;
      title=packet.title;
      body=packet.markdown;
      source=packet.source??"";
    } catch { return null; }
  }
  title=title.trim();
  const safeSource=captureSource(source.trim());
  if(!title||title.length>120||/[\u0000-\u001f\u007f]/.test(title)||!body.trim()||
      encoder.encode(body).length>16384||safeSource===null) return null;
  return {title,body,source:safeSource};
}
const agentContextUrl = (p:string) => "/agent-context?"+new URLSearchParams({project:p});
async function agentContextPage(store:D1MarkdownStore,p:string) {
  const [handoff,souls]=await Promise.all([
    store.read({project:p,kind:"memory",path:"latest-handoff.md"}),
    store.exportPage(p,"soul"),
  ]);
  return page("Agent context",`<p class=eyebrow>PKB / Project memory</p><h1>Agent context</h1>
    <p class=muted>Active project: ${escape(p)}. Nothing is sent to an agent automatically.</p>
    <nav><a class=chip href="${escape(workspaceUrl(p,"memory"))}">Memory</a><a class=chip href="${escape(captureUrl(p))}">Capture inbox</a></nav>
    <section class=panel><h2>Export a handoff</h2>${handoff?"<p>This private download includes <code>latest-handoff.md</code> and only the Soul you select below. Review before sharing.</p>":`<p><a href="${escape(workspaceUrl(p,"memory"))}">Create <code>latest-handoff.md</code> in Memory first.</a></p>`}
    ${handoff?`<form method=get action="/agent-context/export">${hidden("project",p)}<label>Include a Soul (optional)<select name=soul><option value="">No Soul</option>${souls.documents.map(d=>`<option value="${escape(d.path)}">${escape(title(d))}</option>`).join("")}</select></label><button>Download context JSON</button></form>`:""}</section>
    <section class=panel style="margin-top:12px"><h2>Import an agent capture draft</h2><p>Paste a <code>pkb-capture-v1</code> JSON object for this project. Review it in Capture Inbox before it reaches Memory.</p>
    <form method=post action="/capture">${hidden("project",p)}<label>Capture JSON<textarea name=packet required maxlength=32000 placeholder="${escape(JSON.stringify({format:"pkb-capture-v1",project:p,title:"Summary",markdown:"What changed and why",source:"https://example.test/source"}))}"></textarea></label><button>Import as draft</button></form></section>`);
}

async function capturePage(env:Env,p:string) {
  const {results}=await env.DB.prepare("SELECT id,title,body,source,created_at FROM pkb_capture_drafts "+
    "WHERE project=? AND status='pending' ORDER BY created_at,id LIMIT 21").bind(p).all<CaptureDraft>();
  const card=(draft:CaptureDraft)=>`<section class=panel style="margin-top:12px"><h3>${escape(draft.title)}</h3>
    <p class=muted>${escape(draft.created_at)} · ${draft.source ? escape(draft.source) : "Manual capture"}</p><pre>${escape(draft.body)}</pre>
    <form class=row method=post action=/capture/review>${hidden("project",p)}${hidden("id",draft.id)}
    <button name=decision value=approved>Approve to Memory</button><button name=decision value=rejected>Reject</button></form></section>`;
  return page("Capture inbox",`<p class=eyebrow>PKB / Project memory</p><h1>Capture inbox</h1><p class=muted>Active project: ${escape(p)}. Drafts only enter Memory after approval.</p>
    <nav><a class=chip href="${escape(workspaceUrl(p,"note"))}">Workspace</a><a class=chip href="${escape(workspaceUrl(p,"memory"))}">Memory</a></nav>
    <section class=panel><h2>New draft</h2><form method=post action=/capture>
    ${hidden("project",p)}<label>Title<input name=title maxlength=120 required></label>
    <label>Source link (optional)<input name=source type=url maxlength=800 placeholder="https://"></label>
    <label>Markdown<textarea name=body maxlength=16384 required></textarea></label><button>Save draft</button></form></section>
    <h2>Pending review</h2>${results.slice(0,20).map(card).join("")||"<p class=muted>No pending drafts.</p>"}
    ${results.length>20?"<p class=muted>Showing the oldest 20. Review them to see the next drafts.</p>":""}`);
}

const githubSyncUrl = (p:string) => "/github-sync?"+new URLSearchParams({project:p});
async function githubSyncPage(env:Env,p:string) {
  const syncConfigured = Boolean(env.PKB_GITHUB_REPOS?.trim());
  const ready = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='pkb_github_commits'").first();
  const rows = ready ? await listGitHubCommits(env.DB,p) : [];
  const list = rows.map(row=>`<li><span class=muted>${escape(row.repository)} · ${escape(row.date.slice(0,10))}</span> · <a href="${escape(row.url)}" rel="noreferrer">${escape(row.sha.slice(0,10))}</a> · ${escape(row.subject)}</li>`).join("");
  const empty = syncConfigured ? (ready ? "No synced commits in this project yet." : "The operator must apply the GitHub sync migration.") : "GitHub sync is off. Ask the operator to configure an explicit repo allowlist and a Worker Cron Trigger.";
  return page("GitHub commits",`<p class=eyebrow>PKB / Project history</p><h1>GitHub commits</h1>
    <nav><a class=chip href="${escape(workspaceUrl(p,"note"))}">Workspace</a></nav><p class=muted>Active project: ${escape(p)}. Recent synced commit metadata only; imported archives are unchanged.</p>
    <section class=panel><h2>Recent synced commits</h2>${list?'<ul class=docs>'+list+'</ul>':'<p>'+empty+'</p>'}</section>`);
}

async function workspace(env:Env,url:URL) {
  const p=url.searchParams.get("project")??"personal", rawKind=url.searchParams.get("kind")??"note";
  if(!project(p)||!kind(rawKind))return respond("Invalid project or document type.",400);
  const k=rawKind, selected=url.searchParams.get("path"), after=url.searchParams.get("after")??undefined, q=(url.searchParams.get("q")??"").trim().slice(0,120);
  const store=new D1MarkdownStore(env.DB);
  let data;
  try { data=q ? await store.searchPage(p,q,after) : await store.exportPage(p,k,{after}); }
  catch (error) { if(error instanceof Error && error.message==="Invalid search cursor.") return respond(error.message,400); throw error; }
  const doc=selected ? await store.read({project:p,kind:k,path:selected}) : null;
  if(selected&&!doc)return respond("Document not found.",404);
  const list=data.documents;
  const count=await env.DB.prepare("SELECT count(*) AS total FROM pkb_documents WHERE project=? AND kind=?").bind(p,k).first<{total:number}>();
  const {results: known} = await env.DB.prepare("SELECT project, MAX(CASE WHEN kind='note' AND path='start-here.md' THEN substr(markdown,1,140) ELSE NULL END) AS welcome FROM pkb_documents GROUP BY project ORDER BY project LIMIT 60").all<{project:string;welcome:string|null}>();
  const projectCards = known.filter(x=>project(x.project)).map(x=>{
    const label = x.welcome?.match(/^# ([^\r\n]+)/)?.[1] ?? x.project;
    const link = x.welcome ? workspaceUrl(x.project,"note","start-here.md") : workspaceUrl(x.project,"note");
    return `<a class=chip href="${escape(link)}"${x.project===p?' aria-current=page':""}>${escape(label)}</a>`;
  }).join("");
  const shortcuts = known.find(x=>x.project===p)?.welcome ?
    `<a class=chip href="${escape(workspaceUrl(p,"note","start-here.md"))}">Start here</a>` : "";

  const nav=(Object.keys(kindName) as DocumentKind[]).map(t=>`<a class=chip href="${escape(workspaceUrl(p,t))}"${t===k?' aria-current=page':""}>${kindName[t]}</a>`).join("");
  const next=data.next?workspaceUrl(p,k)+"&"+new URLSearchParams({after:data.next,...(q?{q}:{})}):"";
  const incoming = k==="note"&&doc ? await backlinks(env,p,doc.path) : null;
  const incomingPanel = incoming ? `<section class=panel style="margin-top:14px"><h2>Backlinks</h2>${incoming.matched.length?"<ul class=docs>"+incoming.matched.map(source=>`<li><a href="${escape(workspaceUrl(p,"note",source.path))}">${escape(source.path)}</a></li>`).join("")+"</ul>":"<p class=muted>No incoming note links found.</p>"}${incoming.partial?"<p class=muted>Some links may be omitted: this check scans up to 64 candidate notes and the first 32,768 characters of each.</p>":""}</section>`:"";
  const body=`<p class=eyebrow>PKB / Cloudflare workspace</p><div class=row><h1>Command Center</h1><span class=spacer></span><form method=post action=/auth/logout><button>Sign out</button></form></div><p class=muted>Active project: ${escape(p)}</p>${projectCards?`<section class=projects aria-label="Project switcher"><p class=eyebrow>Switch project</p><nav>${projectCards}</nav></section>`:""}<nav aria-label="Project sections">${shortcuts}<a class=chip href="${escape(graphUrl(p))}">Project graph</a><a class=chip href="${escape(captureUrl(p))}">Capture inbox</a><a class=chip href="${escape(agentContextUrl(p))}">Agent context</a><a class=chip href="${escape(githubSyncUrl(p))}">GitHub commits</a>${nav}</nav>
<div class=grid><section class=panel><form method=get action=/workspace>${hidden("kind",k)}<label>Open or create a project<input name=project value="${escape(p)}" required maxlength=64></label><button>Open project</button></form><hr>
<h2>${q?"Project search results":kindName[k]+" ("+(count?.total??0)+")"}</h2><form method=get action=/workspace>${hidden("project",p)}${hidden("kind",k)}<label>Search project<input type=search name=q value="${escape(q)}" maxlength=120></label><button>Find</button></form><ul class=docs>${list.map(d=>`<li><a href="${escape(workspaceUrl(p,d.kind,d.path))}">${escape(title(d))}</a>${q?` <span class=muted>· ${kindName[d.kind]}</span>`:""}</li>`).join("")||(q?"<li>No matching documents in this project.</li>":"<li>No documents on this page.</li>")}</ul>${next?`<p><a href="${escape(next)}">Next page →</a></p>`:""}<a href="${escape(workspaceUrl(p,k))}">New ${k}</a></section>
<section class=panel><h2>${doc?escape(title(doc)):"Create "+k}</h2>${doc?`<article class=reading aria-label="Read document">${markdownPreview(doc.markdown,p)}</article><details><summary>Edit Markdown</summary>`:""}${doc?`<p class=muted>Revision ${doc.revision} · <a href="/markdown?${escape(new URLSearchParams({project:p,kind:k,path:doc.path}).toString())}">Download Markdown</a></p>`:""}<form method=post action=/documents>${hidden("project",p)}${hidden("kind",k)}${hidden("revision",String(doc?.revision??0))}<label>Markdown path<input name=path required maxlength=240 value="${escape(doc?.path??"")}" placeholder="example.md"${doc?" readonly":""}></label><label>Markdown<textarea name=markdown>${escape(doc?.markdown??"")}</textarea></label><button>Save ${k}</button></form>${doc?"</details>":""}${doc&&doc.revision>1?`<p><a href="${escape(historyUrl(p,k,doc.path,doc.revision))}">Revision history</a></p>`:""}</section></div>
${incomingPanel}${k==="note"&&!doc&&!q?`<section class=panel style="margin-top:14px"><h2>Note relationships on this page</h2>${linkList(p,data.documents)}</section>`:""}`;
  return page("Workspace",body);
}

export default {
  async scheduled(_event:unknown,env:Env) {
    const result = await syncGitHubCommits(env);
    if(result.failures) console.warn("PKB GitHub sync reported failures", {repositories:result.repositories,failures:result.failures,pending:result.pending});
  },
  async fetch(r:Request,env:Env) {
    try {
      const u=new URL(r.url);
      if(!env.PKB_ORIGIN || u.origin!==env.PKB_ORIGIN) return respond("Not found",404);
      if(u.pathname==="/api/agent/capture")return await handleAgentIngest(r,env);
      if(r.method!=="GET" && r.method!=="POST")return respond("Method not allowed.",405);
      if(r.method==="POST"&&r.headers.get("Origin")!==env.PKB_ORIGIN)return json({error:"Request origin not allowed."},403);
      const db=env.DB, store=new D1MarkdownStore(db);
      if(r.method==="GET"&&u.pathname==="/api/health") {
        await db.prepare("SELECT id FROM pkb_owner WHERE id=1").first();
        return json({ok:true,app:"pkb",storage:"d1"});
      }
      if(r.method==="GET"&&(u.pathname==="/login"||u.pathname==="/setup")) {
        if(await valid(r,db))return go("/workspace");
        const exists=await owner(db);
        if(!exists && !(Number(env.PKB_SETUP_UNTIL)>seconds())) return page("Owner setup closed","<h1>Owner setup is not enabled</h1><p>Ask the operator for a fresh setup code.</p>",503);
        return loginPage(!exists);
      }
      if(r.method==="POST"&&u.pathname==="/auth/setup") {
        if(!(Number(env.PKB_SETUP_UNTIL)>seconds())||!(/^[a-f0-9]{64}$/.test(env.PKB_SETUP_HASH)))return respond("Owner setup is closed.",403);
        const f=await form(r), code=(f.get("code")??"").trim().toLowerCase(), password=f.get("password")??"";
        if(await owner(db))return respond("Owner setup is already complete.",409);
        if(code.length!==48||!equal(await digest(code),env.PKB_SETUP_HASH))return loginPage(true,"Invalid setup code.");
        if(!passwordLengthOK(password))return loginPage(true,"Use at least 15 characters. A passphrase with spaces is fine.");
        const salt=random(), verifier=await passwordVerifier(password,salt);
        const created=await db.prepare("INSERT INTO pkb_owner(id,salt,verifier) VALUES(1,?,?) ON CONFLICT(id) DO NOTHING RETURNING id").bind(salt,verifier).first();
        return created?await loginSession(db):respond("Owner setup is already complete.",409);
      }
      if(r.method==="POST"&&u.pathname==="/auth/login") {
        const f=await form(r), row=await owner(db), password=f.get("password")??"";
        if(!row)return go("/setup");
        if(!await allowAttempt(db))return respond("Too many attempts. Try again in five minutes.",429,{"Retry-After":"300"});
        if(!passwordLengthOK(password)||!equal(await passwordVerifier(password,row.salt),row.verifier))return loginPage(false,"Incorrect password.");
        await db.prepare("DELETE FROM pkb_signin_limit WHERE id=1").all();
        return await loginSession(db);
      }
      if(!await valid(r,db))return u.pathname.startsWith("/api/")||r.method==="POST"?json({error:"Sign in required."},401):go("/login");
      if(r.method==="POST"&&u.pathname==="/auth/logout") {
        await db.prepare("DELETE FROM pkb_sessions WHERE token_hash=?").bind(await digest(getToken(r))).all();
        return go("/login",makeCookie("",0));
      }
      if(r.method==="GET"&&(u.pathname==="/"||u.pathname==="/workspace"))return await workspace(env,u);
      if(r.method==="GET"&&u.pathname==="/graph")return await graph(env,u);
      if(r.method==="GET"&&u.pathname==="/assets/graph.js")return respond(GRAPH_INTERACTION_JS,200,{"Content-Type":"text/javascript; charset=utf-8"});
      if(r.method==="GET"&&u.pathname==="/github-sync"){
        const p=u.searchParams.get("project")??"personal";
        return project(p)?await githubSyncPage(env,p):respond("Invalid project.",400);
      }


      if(r.method==="GET" && (u.pathname==="/agent-context"||u.pathname==="/agent-context/export")) {
        const p=u.searchParams.get("project")??"personal";
        if(!project(p)) return respond("Invalid project.",400);
        if(u.pathname==="/agent-context") return await agentContextPage(store,p);
        const handoff=await store.read({project:p,kind:"memory",path:"latest-handoff.md"});
        if(!handoff) return respond("No latest-handoff.md in this project.",404);
        const requested=u.searchParams.get("soul")??"";
        let soul:Document|null=null;
        if(requested) {
          try { soul=await store.read({project:p,kind:"soul",path:requested}); }
          catch (error) {
            if(error instanceof Error && error.message==="Invalid portable Markdown path.") return respond(error.message,400);
            throw error;
          }
          if(!soul) return respond("Soul not found in this project.",404);
        }
        const docs=(soul?[handoff,soul]:[handoff]).map(({kind,path,markdown,revision,updatedAt})=>({kind,path,markdown,revision,updatedAt}));
        return respond(JSON.stringify({format:"pkb-handoff-v1",project:p,documents:docs},null,2)+"\n",200,
          {"Content-Type":"application/json; charset=utf-8","Content-Disposition":`attachment; filename="${p}-handoff.json"`});
      }

      if (u.pathname==="/capture" && r.method==="GET") {
        const p=u.searchParams.get("project")??"personal";
        return project(p) ? await capturePage(env,p) : respond("Invalid project.",400);
      }
      if (r.method==="POST" && (u.pathname==="/capture" || u.pathname==="/capture/review")) {
        const f=await form(r), p=f.get("project")??"";
        if(!project(p)) return respond("Invalid project.",400);
        const now=new Date().toISOString();
        if(u.pathname==="/capture"){
          const fields=capturedFields(f,p);
          if(!fields)return page("Invalid capture",`<h1>Invalid capture</h1><p>Use a title and up to 16 KiB of Markdown with an optional HTTPS source. For JSON, use the pkb-capture-v1 format and match the active project.</p><a href="${escape(captureUrl(p))}">Capture inbox</a>`,400);
          const {title,body,source}=fields;
          const id=random().slice(0,24);
          await db.prepare("INSERT INTO pkb_capture_drafts(project,id,title,body,source,created_at) VALUES(?,?,?,?,?,?)").bind(p,id,title,body,source,now).all();
          return go(captureUrl(p));
        }
        const id=f.get("id")??"", decision=f.get("decision");
        if(!/^[a-f0-9]{24}$/.test(id)||(decision!=="approved"&&decision!=="rejected")) return respond("Invalid review.",400);
        const result=await db.prepare("UPDATE pkb_capture_drafts SET status=?,reviewed_at=? WHERE project=? AND id=? AND status='pending' RETURNING id")
          .bind(decision,now,p,id).first<{id:string}>();
        if(!result)return respond("No pending draft found.",404);
        return go(decision==="approved"?workspaceUrl(p,"memory","captures/"+id+".md"):captureUrl(p));
      }

      if(r.method==="POST"&&u.pathname==="/documents") {
        const f=await form(r), values={project:f.get("project")??"",kind:f.get("kind")??"",path:f.get("path")??""};
        if(!kind(values.kind)||!project(values.project)||!/^\d{1,12}$/.test(f.get("revision")??""))return respond("Invalid document.",400);
        try {
          await store.save({...values,kind:values.kind},f.get("markdown")??"",Number(f.get("revision")));
        } catch(error) {
          if(error instanceof Error && error.message.startsWith("Revision conflict")) {
            return page("Revision conflict","<h1>Another edit was saved first</h1><p>Go back and copy your changes, then refresh the note.</p>",409);
          }
          if(error instanceof Error && /Invalid portable Markdown path|Markdown exceeds/.test(error.message))return respond(error.message,400);
          throw error;
        }
        return go(workspaceUrl(values.project,values.kind,values.path));
      }
      if(r.method==="GET"&&(u.pathname==="/markdown"||u.pathname==="/revision")) {
        const k=u.searchParams.get("kind")??"", p=u.searchParams.get("project")??"", file=u.searchParams.get("path")??"";
        if(!kind(k)||!project(p))return respond("Invalid document.",400);
        const key={kind:k,project:p,path:file};
        const requestedRevision=Number(u.searchParams.get("revision"));
        if(u.pathname==="/revision"&&(!Number.isSafeInteger(requestedRevision)||requestedRevision<1))return respond("Invalid revision.",400);
        const row=u.pathname==="/markdown"?await store.read(key):await store.readRevision(key,requestedRevision);
        if(!row)return respond("Document not found.",404);
        if(u.pathname==="/markdown")return respond(row.markdown,200,{"Content-Type":"text/markdown; charset=utf-8","Content-Disposition":"attachment; filename*=UTF-8''"+encodeURIComponent(file.split("/").at(-1)!)});
        const current=await store.read(key);
        const previous=row.revision>1 ? `<a class=chip href="${escape(historyUrl(p,k,file,row.revision-1))}">← Older</a>` : "";
        const newer=current&&row.revision<current.revision ? `<a class=chip href="${escape(historyUrl(p,k,file,row.revision+1))}">Newer →</a>` : "";
        return page("Revision history",`<p class=eyebrow>PKB / Revision history</p><h1>Revision ${row.revision} of ${current?.revision??row.revision}</h1><p>${escape(file)}</p>
          <nav><a class=chip href="${escape(workspaceUrl(p,k,file))}">Current document</a>${previous}${newer}</nav><pre>${escape(row.markdown)}</pre>`);
      }
      return respond("Not found",404);
    } catch {
      return json({error:"PKB could not complete this request."},500);
    }
  }
};
