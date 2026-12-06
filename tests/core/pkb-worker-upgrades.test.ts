import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker from "../../integrations/cloudflare/worker";
import { listGitHubCommits, syncGitHubCommits } from "../../integrations/cloudflare/github-sync";
import type { DocumentDb } from "../../integrations/cloudflare/d1-markdown";
const origin="https://pkb.example.test";
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const token="a".repeat(64);
const repo="fictionary/example";
function fixture(){
  const db=new DatabaseSync(":memory:");
  for(const file of ["0001_pkb_markdown.sql","0002_pkb_owner.sql","0003_pkb_capture.sql","0004_pkb_github_sync.sql"])
    db.exec(readFileSync(new URL("../../integrations/cloudflare/migrations/"+file,import.meta.url),"utf8"));
  const DB:DocumentDb={prepare(sql){
    const st=db.prepare(sql);const bind=(...x:(string|number)[])=>({bind,
      async first<T>(){return (st.get(...x)??null) as T|null;},
      async all<T>(){return {results:st.all(...x) as T[]};}
    });return bind();
  }};
  const env={DB,PKB_ORIGIN:origin,PKB_SETUP_HASH:hash("b".repeat(48)),PKB_SETUP_UNTIL:String(Math.floor(Date.now()/1000)+1800),PKB_AGENT_KEYS:JSON.stringify([{project:"sample",repo,agent:"claude",sha256:hash(token)}])};
  return {db,DB,env};
}
const packet={project:"sample",repo,agent:"claude",event:"turn-1",title:"Fixture decision",markdown:"Tested fixture",source:"https://example.test/result"};
test("Worker agent ingestion is opt-in, project-scoped and queues exactly one review-only draft",async t=>{
  const {db,env}=fixture();t.after(()=>db.close());
  const make=(p:unknown,bearer?:string)=>new Request(origin+"/api/agent/capture",{method:"POST",headers:{"Content-Type":"application/json",Cookie:"__Host-pkb=invalid",...(bearer?{Authorization:"Bearer "+bearer}:{})},body:JSON.stringify(p)});
  assert.equal((await worker.fetch(make(packet,token),{...env,PKB_AGENT_KEYS:undefined})).status,404);
  assert.equal((await worker.fetch(make(packet),env)).status,401);
  for(const wrong of [{project:"wrong"},{repo:"another/repo"},{agent:"codex"}]){
    assert.equal((await worker.fetch(make({...packet,...wrong},token),env)).status,403);
  }
  assert.equal((await worker.fetch(make({...packet,transcript:"private"},token),env)).status,400);
  assert.equal((await worker.fetch(make({...packet,source:"https://example.test/?credential=fiction"},token),env)).status,400);
  assert.equal((await worker.fetch(make({...packet,markdown:"a".repeat(24500)},token),env)).status,413);
  const first=await worker.fetch(make(packet,token),env);assert.equal(first.status,201);
  assert.equal((await worker.fetch(make(packet,token),env)).status,200);
  assert.equal((await worker.fetch(make({...packet,markdown:"changed"},token),env)).status,409);
  assert.deepEqual({...db.prepare("SELECT status,title FROM pkb_capture_drafts").get()},{status:"pending",title:packet.title});
  assert.equal(db.prepare("SELECT count(*) AS n FROM pkb_documents").get()?.n,0);
  const id=(await first.json() as {id:string}).id;
  db.prepare("UPDATE pkb_capture_drafts SET status='approved',reviewed_at='2026-01-01' WHERE project=? AND id=?").run("sample",id);
  assert.equal((await worker.fetch(make(packet,token),env)).status,200);
  assert.equal(db.prepare("SELECT count(*) AS n FROM pkb_documents").get()?.n,1);
});
test("completion hook submits only the explicitly enabled draft and does not resend its receipt",async t=>{
  const {db,env}=fixture();t.after(()=>db.close());
  const root=mkdtempSync(join(tmpdir(),"pkb-hook-"));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const path=join(root,"draft.json");writeFileSync(path,JSON.stringify({format:"pkb-capture-v1",project:"sample",title:"Fixture",markdown:"Small deliberate summary",transcript:"private sentinel"}),{mode:0o600});
  assert.equal(spawnSync("git",["init","-q",root]).status,0);
  assert.equal(spawnSync("git",["-C",root,"remote","add","origin","git@github.com:"+repo+".git"]).status,0);
  const local={PKB_AGENT_ENABLED:"1",PKB_AGENT_ROOT:root,PKB_AGENT_OUTBOX:path,PKB_AGENT_PROJECT:"sample",PKB_AGENT_REPO:repo,PKB_AGENT_ORIGIN:origin,PKB_AGENT_TOKEN:token};
  const script=new URL("../../integrations/cloudflare/agent-hooks/capture.mjs",import.meta.url).href;
  const {submitDraft}=await import(script);
  let requests=0;
  const bridge=(url:URL,init:RequestInit)=>{requests++;assert.doesNotMatch(String(init.body),/sentinel|transcript/);assert.equal(init.redirect,"error");return worker.fetch(new Request(url,init),env);};
  assert.equal(await submitDraft("claude",{...local,PKB_AGENT_ENABLED:"0"},bridge),"disabled");
  assert.equal(await submitDraft("claude",local,bridge),"sent");
  assert.equal(await submitDraft("claude",local,bridge),"already-sent");
  assert.equal(requests,1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM pkb_capture_drafts").get()?.n,1);
});
const row=(n:number,message="Fixture change")=>({sha:n.toString(16).padStart(40,"0"),html_url:"https://untrusted.invalid/commit",commit:{message,committer:{date:"2026-11-01T00:00:00Z",email:"ignore@example.test"}}});
const mock=(fn:(url:URL, init?:RequestInit)=>Response):typeof fetch=>async (url,init)=>fn(new URL(String(url)),init);
test("opt-in GitHub polling pins pagination, retries failures and keeps commit metadata scoped",async t=>{
  const {db,DB}=fixture();t.after(()=>db.close());
  const source={project:"sample",repository:repo,branch:"main"}, env={DB,PKB_GITHUB_REPOS:JSON.stringify([source]),PKB_GITHUB_TOKEN:"fixture_token"};
  assert.equal((await syncGitHubCommits({DB},{fetcher:mock(()=>{throw Error("network");})})).status,"disabled");
  assert.equal((await syncGitHubCommits({...env,PKB_GITHUB_REPOS:JSON.stringify([{...source,repository:"example/.."}])})).status,"error");
  const valid=mock((u,init)=>{
    assert.equal(u.origin,"https://api.github.com");assert.equal(init?.redirect,"error");assert.equal(new Headers(init?.headers).get("authorization"),"Bearer fixture_token");
    return Response.json([row(1,"Change private token abcdef")]);
  });
  assert.equal((await syncGitHubCommits(env,{fetcher:valid})).inserted,1);
  const first=Array.from({length:30},(_,i)=>row(35-i,"Notify dev@example.test\nRaw commit body"));
  assert.equal((await syncGitHubCommits(env,{fetcher:mock(()=>Response.json(first))})).pending,1);
  const pinned=(u:URL)=>{assert.equal(u.searchParams.get("sha"),first[0].sha);assert.equal(u.searchParams.get("page"),"2");};
  assert.equal((await syncGitHubCommits(env,{fetcher:mock(u=>{pinned(u);return new Response(null,{status:429});})})).status,"error");
  assert.equal((await syncGitHubCommits(env,{fetcher:mock(u=>{pinned(u);return Response.json([row(5),row(4),row(3),row(2),row(1)]);})})).inserted,4);
  assert.equal((await syncGitHubCommits(env,{fetcher:mock(()=>Response.json(first))})).inserted,0);
  const rows=await listGitHubCommits(DB,"sample");
  assert.equal(rows.length,35);
  assert.equal((await listGitHubCommits(DB,"other")).length,0);
  assert.match(JSON.stringify(rows),/redacted commit subject|email omitted/);
  assert.doesNotMatch(JSON.stringify(rows),/abcde|Raw commit body|ignore@|untrusted\.invalid/);
});
test("local Soul installation keeps private rules out of Git and preserves existing instructions", async t=>{
  const root=mkdtempSync(join(tmpdir(),"pkb-soul-"));t.after(()=>rmSync(root,{recursive:true,force:true}));
  assert.equal(spawnSync("git",["init","-q",root]).status,0);
  const source=join(root,"handoff.json");
  const file={format:"pkb-handoff-v1",project:"sample",documents:[{kind:"memory",markdown:"Not an instruction"},{kind:"soul",path:"review.md",revision:7,markdown:"Private fixture Soul"}]};
  writeFileSync(source,JSON.stringify(file));
  writeFileSync(join(root,"AGENTS.md"),"# Existing owner instructions\n");
  const script=new URL("../../integrations/cloudflare/install-soul.mjs",import.meta.url).href;
  const {installSoul}=await import(script);
  const opts={agent:"codex",project:"sample",root,packet:source};
  assert.throws(()=>installSoul(opts),/local Git exclude/);
  writeFileSync(join(root,".git","info","exclude"),".pkb-local/\n");
  assert.throws(()=>installSoul({...opts,project:"other"}),/exact project/);
  assert.equal(installSoul(opts).revision,7);
  const pointers=readFileSync(join(root,"AGENTS.md"),"utf8");
  assert.equal(pointers,readFileSync(join(root,"AGENTS.md"),"utf8"));
  assert.match(pointers,/Existing owner instructions.*\n[\s\S]*\.pkb-local\/agents-soul.md/);
  assert.doesNotMatch(pointers,/Private fixture Soul|Not an instruction/);
  assert.match(readFileSync(join(root,".pkb-local","agents-soul.md"),"utf8"),/Private fixture Soul/);
  installSoul(opts);
  assert.equal(readFileSync(join(root,"AGENTS.md"),"utf8"),pointers);
  installSoul({...opts,agent:"opencode",remove:true});
  assert.equal(readFileSync(join(root,"AGENTS.md"),"utf8").trim(),"# Existing owner instructions");
});
