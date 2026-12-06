# PKB Cloudflare Worker edition

This is the native Worker/D1 edition. It runs independently of the full
Next.js application, which remains available on a host with persistent disk.
Do not run these migrations against another application's database.

## Features

- One owner, one-time onboarding, revocable eight-hour browser sessions.
- Project-scoped Markdown notes, memory records and Soul documents.
- Conditional writes and immutable revision history, per-document Markdown
  download, backlinks, and a zoomable note network.
- Project-wide search across Notes, Memory and Souls.
- Owner-only Capture Inbox: review project-scoped drafts before they become
  sourced Memory records. Rejecting never creates a Memory document.
- Manual Agent context handoff export and draft import; review before sharing.
- Walk older/newer versions from Revision history on any Markdown document.
- No vault data is visible to anonymous visitors. Health reports only whether
  the D1 binding is operational. Forms require the exact configured origin.

The Worker edition does not yet implement full Next.js UI parity, Soul
inheritance, agent lifecycle hooks, encryption/sync between vaults, or semantic
indexing. Local CLI/MCP and the full filesystem vault are unchanged.

## Deployment inputs

Apply all SQL migrations in filename order to a fresh D1 database. For an
existing PKB D1 on `0002`, the additive `0003_pkb_capture.sql` migration is
required before enabling Capture Inbox. Compile `worker.ts` and
`d1-markdown.ts` to ES modules and use the resulting `worker.js` as the main
module. Bind the database as `DB`. Set `PKB_ORIGIN` to the exact HTTPS origin;
the server refuses hosts other than this origin. Use a random 24-byte
hexadecimal setup code, place its lowercase SHA-256 hash in `PKB_SETUP_HASH`,
and set an expiry in epoch seconds as `PKB_SETUP_UNTIL`. Never commit or log
the cleartext setup code. Enter it once at `/login` to choose the owner
password. After setup, the same code cannot register another owner.

Avoid public preview URLs for the private workspace. Use a long unique owner
password. There is no self-service password reset; retain a secure copy and
use access controls and D1 backups appropriate for your data.

The test suite uses the real SQL against local SQLite through a D1-shaped
test adapter. For a deployment also verify D1 health, owner sign-in/sign-out,
a private Markdown write/read round trip, and rejection of anonymous requests.

### Opt-in agent handoff

From **Agent context**, download only this project's `latest-handoff.md` and,
optionally, one explicitly selected Soul. The owner downloads a
`pkb-handoff-v1` JSON packet with the Markdown and the exact revision of
each document; nothing is sent to an agent by the Worker.

An agent can produce a small JSON draft to be pasted into **Agent context**:

```json
{"format":"pkb-capture-v1","project":"sample","title":"What changed","markdown":"Verified the preview build.","source":"https://example.test/build"}
```

The packet project must match the open project. A pasted packet never goes
straight into Memory; the owner must review it in Capture Inbox.

### Check before upgrading a live vault

- Back up the approved PKB D1, record the active Worker version, and confirm the
  database binding points to the correct app.
- Apply `0003` first on a separate staging D1 with synthetic data. Exercise
  backlinks, graph zoom/filter, cross-kind search, and approve/reject twice to
  verify only the first review takes effect. Confirm no cross-project exposure.
- Deploy to production only after sign-off. A Worker code rollback does not undo
  a D1 migration. The previous Worker version ignores the additive inbox table.
