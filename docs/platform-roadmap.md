# PKB platform roadmap

Keep Markdown as the source of truth; indexes are rebuildable. Core, CLI, local MCP, and the web UI must keep working without a network or model provider. Track each phase independently; nothing below is complete just because it is listed.

## Baseline audit

- The fork derives from [MIT-licensed PKB](https://github.com/devjarus/personal-knowledge-base/blob/main/LICENSE). Preserve its notice and existing storage, CLI, and MCP behavior.
- The app already indexes resolved wiki and Markdown links, shows backlinks and broken links, and has opt-in S3 sync. MCP uses local stdio. The original architecture had no auth. The optional owner gate is described in the [VPS setup](vps.md); do not expose the web UI without HTTPS and access controls.
- [Logseq's fork](https://github.com/Muddassirshadab/logseq/blob/master/LICENSE.md) is AGPLv3; its [graph implementation](https://github.com/Muddassirshadab/logseq/blob/master/src/main/frontend/extensions/graph/pixi.cljs) is an interaction reference only. No Logseq code is copied.
- The [SEED MCP connector](https://github.com/AbhiWisdom/seed-protocol-mcp) documents opt-in sync and session history; the linked hosted implementation and its license were not verified. Reimplement relevant ideas independently, with no default transcript upload.
- An SVG view is sufficient for a bounded, keyboard-accessible first release and introduces no graph-renderer dependency. Keep the renderer separate from the index. Before raising the render limits, profile real vaults and compare Canvas/WebGL (including Sigma.js). [GSAP](https://gsap.com/community/standard-license/) is separately licensed and kept as a package dependency. It animates workspace and inspector panels, not node simulation, and is skipped under reduced motion.

## Implemented in the local Intelligence slice

[Setup and limits](intelligence.md): project-scoped Markdown records, local ranked retrieval, extractive draft handoffs, append-only review history, project-pinned MCP tools, and versioned Soul profiles with non-expanding inheritance and import/export. Claude Code and Codex lifecycle adapters are opt-in. OpenCode V1 has an opt-in stop adapter; V2 uses local MCP. Optional authenticated browser access and encrypted S3 snapshots are implemented; neither is configured or deployed automatically. The capabilities below that are not described in the setup guide remain planned.

## Phases and release gates

1. **Graph Studio:** ship real global and local note graphs, filtering, inspection and note navigation; verify empty/large vaults, focus, keyboard, mobile, and both themes. Save a visual comparison. Add multi-graph views only as the underlying data sources land.
2. **Portable project memory:** scope each query and write by project, separate shared knowledge, store versioned session summaries and decisions in Markdown. Attach provenance, distinguish proposed from verified claims, and test CLI/MCP handoff between two agent clients before claiming portability. Provider integration must be optional.
3. **Secure access and sync:** implement authentication, scoped authorization, audit, backups and compare-and-swap writes; prove project isolation, recovery, rejection of untrusted memory instructions, and conflict handling. No public deployment before the gates pass.
4. **Souls and learning:** design typed, versioned identities and permissions; test inheritance, explicit sharing, clone/import/export, and precedence. Add Soul Studio, memory review, and correction workflows. Only add consolidation/retention after reversible behavior is tested.
5. **Workspace and extensions:** add linked project, session, skill, and task views from real records; connect agent adapters individually. Extend the design system across editors, command center and settings. Defer plugins until their permissions and failure isolation can be enforced.

Prefer focused upstream-compatible changes. Keep experimental intelligence changes in the fork. Every phase needs a diff, relevant tests, typecheck, production build, and browser evidence for visible changes. Never count blocked checks as passing.
