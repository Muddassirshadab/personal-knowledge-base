import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker, { type Env } from "../../integrations/cloudflare/worker";
const origin="https://pkb.example.test";
const code="a".repeat(48), password="fifteen-length!";
function fixture() {
  const sqlite=new DatabaseSync(":memory:");
  for(const f of ["0001_pkb_markdown.sql","0002_pkb_owner.sql"]) sqlite.exec(readFileSync(new URL("../../integrations/cloudflare/migrations/"+f,import.meta.url),"utf8"));
  const env:Env={PKB_ORIGIN:origin,PKB_SETUP_HASH:createHash("sha256").update(code).digest("hex"),PKB_SETUP_UNTIL:String(Math.floor(Date.now()/1000)+3600),DB:{
    prepare(sql) {
      const stmt=sqlite.prepare(sql);
      const b=(...args:(string|number)[])=>({bind:b,async first<T>(){return (stmt.get(...args)??null) as T|null;},async all<T>(){return {results:stmt.all(...args) as T[]};}});
      return b();
    }
  }};
  return {sqlite,env};
}
function get(path:string, cookie?:string) {return new Request(origin+path,{headers:cookie?{Cookie:cookie}:{}});}
function post(path:string, body:Record<string,string>, cookie?:string, from=origin) {return new Request(origin+path,{method:"POST",headers:{Origin:from,...(cookie?{Cookie:cookie}:{})},body:new URLSearchParams(body)});}
test("Worker protects notes, provisions a single owner, and persists private Markdown with history",async t=>{
  const {sqlite,env}=fixture();t.after(()=>sqlite.close());const run=(r:Request)=>worker.fetch(r,env);
  assert.deepEqual(await (await run(get("/api/health"))).json(),{ok:true,app:"pkb",storage:"d1"});
  assert.equal((await run(get("/workspace"))).headers.get("location"),"/login");
  assert.equal((await run(get("/login"))).headers.get("Referrer-Policy"),"same-origin");
  assert.equal((await run(post("/auth/setup",{code,password},undefined,"null"))).status,403);
  const d={project:"atlas",kind:"note",path:"review.md",markdown:"# Local verification <script>test</script>",revision:"0"};
  assert.equal((await run(post("/documents",d))).status,401);
  assert.match(await (await run(post("/auth/setup",{code:"z".repeat(48),password}))).text(),/Invalid setup code/);
  assert.match(await (await run(post("/auth/setup",{code,password:password.slice(0,-1)}))).text(),/at least 15 characters/);
  const setup=await run(post("/auth/setup",{code:" "+code.toUpperCase()+" ",password}));
  assert.equal(setup.status,303);
  const cookie=setup.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  assert.match(setup.headers.get("set-cookie")!,/Secure; HttpOnly; SameSite=Strict/);
  assert.equal((await run(post("/auth/setup",{code,password}))).status,409);
  assert.equal((await run(post("/documents",d,cookie,"https://untrusted.invalid"))).status,403);
  assert.equal((await run(post("/documents",d,cookie))).status,303);
  const read="/workspace?project=atlas&kind=note&path=review.md";
  const ui=await (await run(get(read,cookie))).text();
  assert.match(ui,/Local verification &lt;script&gt;test/);
  assert.doesNotMatch(ui,/<script>test/);
  const welcome={project:"other",kind:"note",path:"start-here.md",revision:"0",markdown:"# Other Workspace\n- [Repository](https://github.com/example/repo)\n- [Not allowed](javascript:alert(1))\n- [[decisions|Decisions]]"};
  assert.equal((await run(post("/documents",welcome,cookie))).status,303);
  const switched=await (await run(get("/workspace?project=other&kind=note&path=start-here.md",cookie))).text();
  assert.match(switched,/aria-label="Project switcher"/);
  assert.match(switched,/Other Workspace/);
  assert.match(switched,/href="https:\/\/github.com\/example\/repo"/);
  assert.doesNotMatch(switched,/href="javascript:/i);
  assert.match(switched,/path=decisions.md/);
  assert.doesNotMatch(switched,/Local verification/);
  assert.equal((await run(post("/documents",d,cookie))).status,409);
  assert.equal((await run(post("/documents",{...d,revision:"1",markdown:"# Second"},cookie))).status,303);
  const exportFile=await run(get("/markdown?project=atlas&kind=note&path=review.md",cookie));
  assert.equal(await exportFile.text(),"# Second");
  assert.match(exportFile.headers.get("Content-Disposition")!,/attachment/);
  assert.match(await (await run(get("/revision?project=atlas&kind=note&path=review.md&revision=1",cookie))).text(),/Local verification/);
  assert.equal((await run(get("/markdown?project=other&kind=note&path=review.md",cookie))).status,404);
  assert.equal((await run(post("/auth/logout",{},cookie))).status,303);
  assert.equal((await run(get(read,cookie))).headers.get("location"),"/login");
  assert.equal((await run(post("/auth/login",{password}))).status,303);
});
test("expired or unconfigured setup is closed and other origins are rejected",async t=>{
  const {sqlite,env}=fixture();t.after(()=>sqlite.close());env.PKB_SETUP_UNTIL="not-a-date";
  assert.equal((await worker.fetch(post("/auth/setup",{code,password}),env)).status,403);
  assert.equal((await worker.fetch(new Request("https://another.example.test/api/health"),env)).status,404);
});

test("Project graph protects and groups documents and resolves only project-local wiki links", async t => {
  const {sqlite,env}=fixture();
  t.after(()=>sqlite.close());
  const run=(r:Request)=>worker.fetch(r,env);
  const route="/graph?project=atlas";
  const locked=await run(get(route));
  assert.equal(locked.status,303);
  assert.equal(locked.headers.get("location"),"/login");
  const signup=await run(post("/auth/setup",{code,password}));
  const cookie=signup.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const create=async (project:string,kind:string,path:string,markdown:string)=>{
    assert.equal((await run(post("/documents",{project,kind,path,markdown,revision:"0"},cookie))).status,303);
  };
  for(let i=0;i<12;i++)await create("atlas","note","archive-"+i+".md","# Archive "+i);
  await create("atlas","note","start-here.md","# Atlas <script>Map</script>\n[[status|Status]] [[status#heading]] [[foreign]]");
  await create("atlas","note","status.md","# Ship checklist");
  await create("atlas","note","example.md","# Example\n~~~md\n[[status]]\n~~~\n\`[[status]]\`");
  await create("other","note","must-not-leak.md","# Other source\n[[status]]");
  await create("atlas","memory","handoff.md","# Handoff");
  await create("atlas","soul","role.md","# Editor Soul");
  await create("other","note","foreign.md","# Other project's private title");
  const workspace=await (await run(get("/workspace?project=atlas",cookie))).text();
  assert.match(workspace,/href="\/graph\?project=atlas">Project graph/);
  const response=await run(get(route,cookie));
  assert.equal(response.status,200);
  assert.equal(response.headers.get("cache-control"),"no-store");
  const html=await response.text();
  assert.match(html,/Atlas &lt;script&gt;Map&lt;\/script&gt;/);
  assert.doesNotMatch(html,/<script>Map/);
  assert.match(html,/kind=note&amp;path=status.md">Ship checklist/);
  assert.match(html,/kind=memory&amp;path=handoff.md">Handoff/);
  assert.match(html,/kind=soul&amp;path=role.md">Editor Soul/);
  assert.equal((html.match(/aria-label="links to"/g)??[]).length,1);
  assert.doesNotMatch(html,/foreign|Other project/);
  const note = await (await run(get("/workspace?project=atlas&path=status.md",cookie))).text();
  const incoming = note.match(/<h2>Backlinks<\/h2>(.*?)<\/section>/)?.[1];
  assert.ok(incoming);
  assert.match(incoming,/path=start-here.md/);
  assert.doesNotMatch(incoming,/must-not-leak|example\.md/);
  const draft = await (await run(get("/workspace?project=atlas&path=start-here.md",cookie))).text();
  assert.match(draft,/path=status.md">Status<\/a>/);
  assert.doesNotMatch(draft,/status%23heading\.md/);
  assert.match(html,/<svg class="note-svg"/);
  assert.match(html,/<line x1=/);
  const filtered = await (await run(get("/graph?project=atlas&q=ship&zoom=2",cookie))).text();
  const svg = filtered.match(/<svg class="note-svg"[\s\S]*?<\/svg>/)?.[0];
  assert.ok(svg);
  assert.match(svg,/width:200%/);
  assert.match(svg,/path=status.md/);
  assert.doesNotMatch(svg,/path=start-here.md|<line x1=/);
  assert.equal((await run(get("/graph?project=../other",cookie))).status,400);
});
