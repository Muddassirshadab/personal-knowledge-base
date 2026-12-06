import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";

test("installed entry points preserve project handoffs across processes and scoped MCP", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kb-hook-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { ...process.env, KB_ROOT: root, KB_PROJECT: "atlas" };
  const run = (args: string[], body?: object) => {
    const out = spawnSync(process.execPath, ["bin/kb.mjs", "intelligence", ...args], {
      input: body && JSON.stringify(body), encoding: "utf8", env, timeout: 15000,
    });
    assert.equal(out.status, 0, out.stderr);
    return JSON.parse(out.stdout);
  };
  const start = { hook_event_name: "SessionStart" };
  run(["hook", "claude", "atlas"], {
    hook_event_name: "Stop", session_id: "example", last_assistant_message: "Wrote the release notes. Next: review them.",
  });
  const first = run(["context", "atlas"]).items[0];
  assert.equal(first.status, "draft");
  assert.doesNotMatch(JSON.stringify(run(["hook", "codex", "atlas"], start)), /release notes/);
  run(["review", "atlas", first.id]);
  assert.match(JSON.stringify(run(["hook", "codex", "atlas"], start)), /release notes/);
  assert.doesNotMatch(JSON.stringify(run(["hook", "codex", "other"], start)), /release notes/);

  const child = spawn(process.execPath, ["bin/mcp.mjs"], { env, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => child.kill());
  const replies = createInterface({ input: child.stdout! });
  const receive = async (message: object) => {
    const incoming = once(replies, "line", { signal: AbortSignal.timeout(10000) });
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
    const [value] = await incoming;
    return JSON.parse(value);
  };
  const init = await receive({ id: 1, method: "initialize", params: {
    protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "fixture-client", version: "1.0.0" },
  }});
  assert.equal(init.result.serverInfo.name, "personal-kb");
  child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  const context = await receive({ id: 2, method: "tools/call", params: { name: "pkb_project_context", arguments: {} } });
  assert.match(JSON.stringify(context), /release notes/);
  assert.match(JSON.stringify(context), /atlas/);
  const proposal = await receive({ id: 3, method: "tools/call", params: { name: "pkb_remember", arguments: {
    kind: "correction", title: "Draft note", body: "Proposed by another agent.",
  }}});
  assert.match(JSON.stringify(proposal), /draft/);
  assert.doesNotMatch(JSON.stringify(run(["hook", "claude", "atlas"], start)), /Proposed by another agent/);
});
