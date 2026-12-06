# Opt-in agent memory capture

The completion hook sends only the explicitly prepared `pkb-capture-v1` JSON outbox to the private Capture Inbox. It never opens transcripts, stdin, logs, browser history, or other local project files. It does not infer a summary from the conversation and cannot read or approve Memory. The agent writes a deliberately safe summary by following the opted-in project rule below.

## Configure one project and agent

- Generate a different random 32-byte lowercase hex bearer token for each project, repository and agent. Keep it only in the local secret environment `PKB_AGENT_TOKEN`. Store the corresponding SHA-256 hex digest in the Worker secret `PKB_AGENT_KEYS`, e.g. `[{"project":"sample","repo":"example/sample","agent":"claude","sha256":"<64 lowercase hex chars>"}]`. Remove an entry to revoke its credential. Never paste a cleartext token into a hook config or commit it.
- Set `PKB_AGENT_ENABLED=1`, `PKB_AGENT_ORIGIN` (the exact HTTPS PKB host), `PKB_AGENT_PROJECT=sample`, `PKB_AGENT_REPO=example/sample`, and `PKB_AGENT_ROOT` (the absolute trusted checkout path). The helper checks that checkout's local GitHub origin matches. Set `PKB_AGENT_OUTBOX` to an absolute, owner-controlled path **outside Git**. Use a different outbox per agent/repo, with user-only permissions.
- Optional `PKB_AGENT_QUIET=1` suppresses the generic failure diagnostic. Failure leaves the outbox unchanged. HTTP delivery is idempotent, including retries after owner review. The local receipt is written after a verified response.

Use Node 24+. Register the hook only in a trusted project. Before altering existing agent configuration, merge the entry without replacing other hooks.

- **Claude Code**: Add the following to the existing `.claude/settings.local.json` Stop hooks. See the [official hook reference](https://code.claude.com/docs/en/hooks).
- **Codex CLI**: Add the same Stop entry to the existing `.codex/hooks.json`, replacing the last command argument with `codex`. Review the exact command if hook approval is requested. See [Codex hooks](https://developers.openai.com/codex/hooks).
- **OpenCode V1**: Add an untracked local `.opencode/plugins/pkb-cloud-capture.js` that exports `PkbCloudCapture` from the absolute path to `agent-hooks/opencode.mjs`. Keep `capture.mjs` next to that implementation. The plugin uses only `session.idle`; other versions are not configured. See [OpenCode V1 plugins](https://opencode.ai/v1/docs/plugins/).

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node /absolute/pkb/integrations/cloudflare/agent-hooks/capture.mjs claude",
            "timeout": 12
          }
        ]
      }
    ]
  }
}
```

Adjust quoting for spaces and the local shell. Successful Claude hooks are silent and Codex emits only an empty JSON object. The hook does not ask the agent to continue another turn.

## Opt-in project rule

Add this rule to the approved project Soul or project instructions only after configuring an outbox and verifying scope:

> Before finishing a meaningful task, verify this is the configured project and repository and that the owner opted in. If unclear, do nothing. Otherwise, write one small capture JSON object atomically to the owner-supplied outbox path. Include only a new, deliberately shareable decision, result, or next step. Do not include credentials, raw logs or conversations, customer data, other projects, or URLs with sensitive parameters. Do not read the credential or send data directly. If nothing useful changed, leave the outbox alone. The configured completion hook will queue the draft for review.

Example:

```json
{"format":"pkb-capture-v1","project":"sample","title":"Verified fixtures","markdown":"The fixture now parses. Next: check the staging result.","source":"https://example.test/result"}
```

Source is optional and must be HTTPS without user info or query strings. Owner approval remains necessary for Memory. The adapter is verified with synthetic fixtures; it does not provision live subscriptions or vendor sessions.
