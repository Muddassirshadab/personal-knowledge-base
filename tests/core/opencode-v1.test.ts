import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
// @ts-expect-error native OpenCode plugins are plain ESM for direct installation.
import { makeOpenCodeV1Plugin } from "../../integrations/opencode/v1.mjs";

const directory = resolve("demo-project");
const config = {
  directory,
  kbRoot: resolve("demo-kb"),
  node: process.execPath,
  cli: resolve("bin/kb.mjs"),
  project: "demo",
  soul: "developer",
};
const session = { id: "ses_demo", directory };
const message = {
  info: { id: "msg_demo", sessionID: session.id, role: "assistant", time: { completed: 1 } },
  parts: [
    { type: "reasoning", text: "not user-visible" }, { type: "tool", text: "private tool output" },
    { type: "text", text: "synthetic context", synthetic: true },
    { type: "text", text: "Review complete." }, { type: "text", text: "Next: test recovery." },
  ],
};
const idle = { event: { type: "session.idle", properties: { sessionID: session.id } } };

function fixture({ sessionData = session, messageData = [message], ok = true } = {}) {
  const calls: unknown[] = [];
  const runs: unknown[] = [];
  const client = { session: {
    get: async (args: unknown) => { calls.push(args); return { data: sessionData }; },
    messages: async (args: unknown) => { calls.push(args); return { data: messageData }; },
  } };
  const plugin = makeOpenCodeV1Plugin(config, async (_config: unknown, payload: unknown) => {
    runs.push(payload);
    return ok;
  });
  return { plugin, client, calls, runs };
}

test("only the final assistant text passes to the bound PKB hook; duplicate idle events are ignored", async () => {
  const { plugin, client, calls, runs } = fixture();
  const hook = await plugin({ directory, client });
  await hook.event(idle);
  await hook.event(idle);
  assert.deepEqual(calls[1], { path: { id: session.id }, query: { directory, limit: 1 } });
  assert.deepEqual(runs, [{
    hook_event_name: "Stop", session_id: session.id,
    last_assistant_message: "Review complete.\n\nNext: test recovery.",
  }]);
});

test("foreign project or child session never requests messages", async () => {
  const base = fixture();
  assert.deepEqual(await base.plugin({ directory: resolve("other-project"), client: base.client }), {});
  assert.equal(base.calls.length, 0);
  const foreign = fixture({ sessionData: { ...session, directory: resolve("other-project") } });
  await (await foreign.plugin({ directory, client: foreign.client })).event(idle);
  assert.equal(foreign.calls.length, 1);
  assert.equal(foreign.runs.length, 0);
  const child = fixture({ sessionData: Object.assign({}, session, { parentID: "ses_parent" }) });
  await (await child.plugin({ directory, client: child.client })).event(idle);
  assert.equal(child.calls.length, 1);
  assert.equal(child.runs.length, 0);
});

test("skips user messages, wrong-session replies, and an unexpectedly broad response", async () => {
  for (const messages of [
    [{ ...message, info: { ...message.info, role: "user" } }],
    [{ ...message, info: { ...message.info, sessionID: "ses_elsewhere" } }],
    [message, message],
    [{ ...message, parts: [{ type: "text", text: "a".repeat(100_001) }] }],
  ]) {
    const { plugin, client, runs } = fixture({ messageData: messages });
    await (await plugin({ directory, client })).event(idle);
    assert.equal(runs.length, 0);
  }
});

test("does not record irrelevant events and can retry a failed hook", async () => {
  const { plugin, client, calls, runs } = fixture({ ok: false });
  const hook = await plugin({ directory, client });
  await hook.event({ event: { type: "session.created" } });
  assert.equal(calls.length, 0);
  await hook.event(idle);
  await hook.event(idle);
  assert.equal(runs.length, 2);
});

test("requires explicit absolute paths and rejects ambiguous project names", () => {
  assert.throws(() => makeOpenCodeV1Plugin({ ...config, project: "--soul" }), /valid PKB project/);
  assert.throws(() => makeOpenCodeV1Plugin({ ...config, cli: "./bin/kb.mjs" }), /absolute paths/);
});
