import { execFile } from "node:child_process";
import { basename, isAbsolute, resolve } from "node:path";

const MAX_TEXT = 100_000;
const SEEN_LIMIT = 256;
const PROJECT = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SOUL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function configuration(options) {
  if (typeof options.project !== "string" || !PROJECT.test(options.project)) {
    throw new TypeError("Bind the adapter to one valid PKB project.");
  }
  if (options.soul !== undefined &&
      (typeof options.soul !== "string" || !SOUL.test(options.soul) || options.soul.length > 64)) {
    throw new TypeError("Invalid PKB Soul identifier.");
  }
  for (const key of ["directory", "kbRoot", "node", "cli"]) {
    if (typeof options[key] !== "string" || !isAbsolute(options[key])) {
      throw new TypeError("Use explicit absolute paths for the OpenCode directory, KB root, Node, and PKB CLI.");
    }
  }
  if (basename(options.cli) !== "kb.mjs" || !/^node(?:\.exe)?$/i.test(basename(options.node))) {
    throw new TypeError("Select the Node executable and PKB bin/kb.mjs.");
  }
  return {
    project: options.project,
    soul: options.soul,
    directory: resolve(options.directory),
    kbRoot: resolve(options.kbRoot),
    node: resolve(options.node),
    cli: resolve(options.cli),
  };
}

function runLocalHook(config, payload) {
  const args = [config.cli, "intelligence", "hook", "opencode", config.project];
  if (config.soul) args.push("--soul", config.soul);
  return new Promise((resolveHook) => {
    const child = execFile(config.node, args, {
      cwd: config.directory,
      env: { KB_ROOT: config.kbRoot },
      shell: false,
      timeout: 10_000,
      maxBuffer: 32_768,
      windowsHide: true,
    }, (error) => resolveHook(!error));
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify(payload));
  });
}

function finalText(item, sessionID) {
  const { info, parts } = item ?? {};
  if (info?.role !== "assistant" || info.sessionID !== sessionID ||
      typeof info.id !== "string" || !info.id || !Number.isFinite(info.time?.completed) ||
      info.error || info.summary || !Array.isArray(parts)) return null;
  let text = "";
  for (const part of parts) {
    if (part?.type !== "text" || part.synthetic || part.ignored || typeof part.text !== "string") continue;
    if (text.length + part.text.length + 2 > MAX_TEXT) return null;
    text += (text ? "\n\n" : "") + part.text;
  }
  return text.trim() ? { id: info.id, text: text.trim() } : null;
}

/**
 * Opt-in OpenCode V1 plugin factory. The supplied client is OpenCode's own
 * documented, in-process V1 plugin client; no transcript file is opened.
 */
export function makeOpenCodeV1Plugin(options, run = runLocalHook) {
  const config = configuration(options);
  return async ({ directory, client }) => {
    if (typeof directory !== "string" || !isAbsolute(directory) || resolve(directory) !== config.directory ||
        typeof client?.session?.get !== "function" || typeof client?.session?.messages !== "function") return {};
    const active = new Set();
    const seen = new Set();
    return {
      async event({ event }) {
        if (event?.type !== "session.idle") return;
        const sessionID = event.properties?.sessionID;
        if (typeof sessionID !== "string" || !sessionID.trim() || sessionID.length > 160 ||
            active.has(sessionID) || active.size >= 4) return;
        active.add(sessionID);
        try {
          const path = { id: sessionID };
          const query = { directory: config.directory };
          const session = (await client.session.get({ path, query })).data;
          if (session?.id !== sessionID || session.parentID ||
              typeof session.directory !== "string" || !isAbsolute(session.directory) ||
              resolve(session.directory) !== config.directory) return;
          const result = (await client.session.messages({ path, query: { ...query, limit: 1 } })).data;
          if (!Array.isArray(result) || result.length !== 1) return;
          const message = finalText(result[0], sessionID);
          const dedupe = JSON.stringify([sessionID, message?.id]);
          if (!message || seen.has(dedupe)) return;
          const ok = await run(config, {
            hook_event_name: "Stop",
            session_id: sessionID,
            last_assistant_message: message.text,
          });
          if (ok) {
            seen.add(dedupe);
            if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value);
          }
        } catch {
          // An unavailable API or rejected save must not interrupt OpenCode.
          // Do not put private message data or subprocess output in a log.
        } finally {
          active.delete(sessionID);
        }
      },
    };
  };
}
