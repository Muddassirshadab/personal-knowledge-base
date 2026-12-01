import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../..", import.meta.url));

test("search accepts a positive result limit and rejects invalid limits", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "kb-search-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "first.md"), "# First\nSearch fixture\n");
  await writeFile(join(directory, "second.md"), "# Second\nSearch fixture\n");

  const search = (limit: string) => exec(process.execPath, [
    join(root, "bin/kb.mjs"), "search", "fixture", `--limit=${limit}`, "--json",
  ], {
    cwd: root,
    env: { ...process.env, KB_ROOT: directory, KB_SEMANTIC: "off" },
    timeout: 30_000,
  });

  const { stdout } = await search("1");
  assert.equal(JSON.parse(stdout).length, 1);
  for (const limit of ["0", "-1", "1.5", "Infinity", "bad", "9007199254740992"]) {
    await assert.rejects(search(limit), { code: 1, stderr: /--limit must be a positive integer/ });
  }
});
