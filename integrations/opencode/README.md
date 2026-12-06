# OpenCode V1 local handoff capture

This optional, stop-only plugin targets **OpenCode V1**. Its contracts were
checked against the v1.4.0 source. Do not add it to OpenCode V2 configuration.
For V2 use the explicit PKB CLI/MCP workflow until there is a native connector that
can read only the last assistant reply. The V2 success event identifies the session,
not the message, and the documented server plugin context reader returns the
conversation rather than a single bounded reply.

Install **only** for a project in which final assistant replies may be processed
into local PKB handoff drafts. Keep the loader private and outside the versioned
project files. From the project's root, create a **local, untracked**
.opencode/plugins/pkb-handoff.js. Adapt these absolute paths:

    import { makeOpenCodeV1Plugin } from "/home/you/pkb/integrations/opencode/v1.mjs";

    export const PkbHandoff = makeOpenCodeV1Plugin({
      directory: "/home/you/projects/example",
      kbRoot: "/home/you/notes/kb",
      node: "/home/you/.local/bin/node",
      cli: "/home/you/pkb/bin/kb.mjs",
      project: "example",
      // soul: "developer", // optional: must be associated with this project
    });

Use a locally installed Node 24+ binary named node (node.exe on Windows) and a
local PKB checkout with its dependencies installed. Configure this only on a
machine where you control both the project and the OpenCode server. Reload
OpenCode to activate. Remove the loader and reload to disable. Do not install
it in the global plugins folder.

On session idle the plugin uses the built-in V1 plugin client to read session
metadata and request exactly one latest message. It skips child or foreign
sessions, user messages, incomplete or failed replies, synthetic text and
non-text parts. The assistant text goes on stdin to the local PKB CLI, never into
shell arguments or logs. The adapter opens no transcripts, runs no model,
injects no prompts, and calls no external service. PKB summarizes the reply and
stores a draft for user review. Do not include credentials or sensitive content
in a project with this adapter enabled; secret detection is not exhaustive.

References: [OpenCode V1 plugins](https://opencode.ai/v1/docs/plugins/),
[V1 plugin SDK types](https://github.com/anomalyco/opencode/blob/v1.4.0/packages/plugin/src/index.ts),
[V1 message API types](https://github.com/anomalyco/opencode/blob/v1.4.0/packages/sdk/js/src/gen/types.gen.ts),
[V1 in-process plugin client](https://github.com/anomalyco/opencode/blob/v1.4.0/packages/opencode/src/plugin/index.ts),
[V2 server plugins](https://opencode.ai/docs/build/plugins/server/).
