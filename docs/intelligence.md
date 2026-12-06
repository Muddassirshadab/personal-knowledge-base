# Local intelligence and agent handoff

Open **Intelligence** in the PKB sidebar, or go to `/intelligence`. Create Souls for different projects and use Project Memory to record decisions, corrections, reusable workflows, and handoffs. Project IDs are lowercase slugs such as `atlas`.

## Local data and trust

- Records and Soul revisions are Markdown files in `$KB_ROOT/.pkb-intelligence/`. The ordinary notes S3 sync intentionally ignores it. For multi-device Intelligence records, use the separate, encrypted sync described in [private VPS and sync setup](vps.md), or back up the directory independently. Do not publish the backend port. Use separate KB roots for untrusted clients because original stdio note tools are vault-wide.
- Souls allow custom instructions, project allowlists, inheritance, revision history, cloning and Markdown export/import. The effective project allowlist can only get narrower down the inheritance chain. Review imported Souls before selecting them for an agent. This does not provide OS-level sandboxing or change the selected agent's permissions.
- Search is lexical by default. Opt-in semantic ranking uses the existing local model on at most 24 candidates and falls back to lexical results if unavailable. First use may download model weights; text stays in the local process. Age changes retrieval, not deletion. Duplicate turn summaries from the same project, source and session do not create another record.
- Hooks summarize the final agent message extractively. They do not read transcripts or call another model. Captured summaries are **drafts** until a person reviews them, and even reviewed material is reference, not proof of completion or authorization to act. Do not submit secrets; rejection of recognizable formats is only a backup precaution.
- If an interrupted Soul write leaves the store locked, stop all writers and remove only the empty `$KB_ROOT/.pkb-intelligence/souls/.write-lock` directory before retrying. Never remove a live lock.

The relationship viewer at `/intelligence/relationships` renders real project, Soul and attributed handoff edges from the vault. It does not guess task dependencies. Consolidation is extractive; it makes a reviewable draft with source IDs and never replaces the originals.

## CLI and MCP

Run these from this repo with `pnpm kb` in place of `kb`, or use the linked executable:

```sh
kb intelligence projects
printf '%s' 'Use cursor pagination; verify against the integration suite.' | kb intelligence remember atlas "Pagination decision" --kind decision
kb intelligence context atlas --query pagination
kb intelligence context atlas --reviewed
kb intelligence context atlas --query accessibility --semantic
kb intelligence consolidate atlas
kb intelligence consolidate atlas --save
kb intelligence soul list
kb intelligence soul history developer
kb intelligence soul clone developer reviewer --name "Reviewer"
kb intelligence soul export reviewer > reviewer.md
kb intelligence soul import < reviewer.md
```

Set `KB_ROOT` to your vault and `KB_PROJECT=atlas` in a trusted local MCP server configuration running `node /path/to/pkb/bin/mcp.mjs`. The project-pinned tools are `pkb_project_context`, `pkb_soul_context`, and `pkb_remember`. Without `KB_PROJECT`, the new tools are not exposed. OpenCode and other local MCP clients can read approved context and write draft handoffs through these tools.

## Opt-in automatic capture and resume: Claude Code and Codex

Both clients can pass JSON to the same lifecycle adapter. Merge the example into your **project** hook settings, substituting an absolute checkout path, a private KB root (exported into the agent process), and your explicit project slug. Set `--soul developer` on the command only if you want that specific local Soul and its project allowlist permits this project.

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "node /absolute/pkb/bin/kb.mjs intelligence hook claude atlas" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "node /absolute/pkb/bin/kb.mjs intelligence hook claude atlas" }] }]
  }
}
```

- **Claude Code:** merge in `.claude/settings.local.json` and review the hooks. See [Claude Code hooks](https://code.claude.com/docs/en/hooks).
- **Codex:** replace `hook claude` with `hook codex`, merge in `.codex/hooks.json`, and review/trust the local hook definitions. See [Codex hooks](https://developers.openai.com/codex/hooks).
- **OpenCode:** configure the same local stdio server through [OpenCode MCP](https://opencode.ai/docs/mcp-servers), then ask the agent to load project context when starting and save a draft with `pkb_remember` at handoff. [OpenCode V1 capture adapter](../integrations/opencode/README.md) provides optional stop-only automatic capture. It is not a V2 plugin and does not automatically inject context at startup.

Before an agent runs hooks against real work, test with a temporary KB root, a sample `Stop` payload, and `kb intelligence context atlas`. Approve the draft in Intelligence Studio before relying on it; the next agent's SessionStart will include only reviewed entries. Cross-agent round trips are exercised with actual local CLI/MCP processes and fixture payloads, not live vendor accounts.
