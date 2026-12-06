import type { Command } from "commander";
import { agentSource, getHandoffContext, runHandoffHook } from "../core/intelligence/handoff";
import { consolidateMemory, getProjectContext, listProjects, memoryKind, remember, reviewMemory } from "../core/intelligence/memory";

async function input(maxBytes: number) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += part.length;
    if (bytes > maxBytes) throw new Error("Input is too large.");
    chunks.push(part);
  }
  return Buffer.concat(chunks).toString("utf8");
}

import { cloneSoul, exportSoul, importSoul, listSoulRevisions, listSouls } from "../core/intelligence/souls";

const json = (value: unknown) => console.log(JSON.stringify(value, null, 2));

export function registerIntelligenceCommands(program: Command) {
  const intelligence = program.command("intelligence").description("Local project memory, Souls and agent handoff");
  intelligence.command("sync").option("--dry-run", "preview changes without writing")
    .description("Merge encrypted intelligence snapshots through configured S3 storage")
    .action(async (options: { dryRun?: boolean }) => {
      const { syncConfiguredIntelligence } = await import("../core/intelligence/sync");
      json(await syncConfiguredIntelligence(options.dryRun));
    });
  intelligence.command("projects").description("List projects with memory").action(async () => json(await listProjects()));
  intelligence.command("consolidate").argument("<project>").option("--save", "store a reviewable draft rather than only previewing it")
    .action(async (project: string, options: { save?: boolean }) => json(await consolidateMemory(project, options.save)));
  intelligence.command("context").argument("<project>").option("--query <text>").option("--reviewed", "omit unreviewed drafts")
    .option("--semantic", "opt in to bounded local semantic ranking")
    .option("--soul <id>", "render bounded hook context for the selected Soul")
    .action(async (project: string, options: { query?: string; reviewed?: boolean; semantic?: boolean; soul?: string }) => {
      if (options.soul) console.log(await getHandoffContext(project, options.soul));
      else json(await getProjectContext(project, { query: options.query, reviewedOnly: options.reviewed, semantic: options.semantic }));
    });
  intelligence.command("remember").argument("<project>").argument("<title>")
    .option("--kind <kind>", "memory, decision, correction, workflow or handoff", "memory")
    .option("--evidence <reference...>").option("--draft", "mark as unreviewed agent memory")
    .description("Read Markdown from stdin and save a project memory")
    .action(async (project: string, title: string, options: { kind: string; evidence?: string[]; draft?: boolean }) =>
      json(await remember({
        project, title, kind: memoryKind.parse(options.kind), body: await input(30_000),
        source: options.draft ? "mcp" : "manual", evidence: options.evidence,
      })));
  intelligence.command("review").argument("<project>").argument("<id>")
    .description("Mark an inspected draft as reviewed without deleting its history")
    .action(async (project: string, id: string) => json(await reviewMemory(project, id)));
  const soul = intelligence.command("soul").description("Manage versioned portable Soul profiles");
  soul.command("list").action(async () => json(await listSouls()));
  soul.command("history").argument("<id>").action(async (id: string) => json(await listSoulRevisions(id)));
  soul.command("clone").argument("<from>").argument("<to>").option("--name <name>")
    .action(async (from: string, to: string, options: { name?: string }) => json(await cloneSoul(from, to, options.name)));
  soul.command("export").argument("<id>").action(async (id: string) => { process.stdout.write(await exportSoul(id)); });
  soul.command("import").option("--revision <n>", "require this current revision (default creates a new Soul)", "0")
    .action(async (options: { revision: string }) => {
      if (!/^\d+$/.test(options.revision)) throw new Error("Revision must be a non-negative integer.");
      json(await importSoul(await input(1_048_576), Number(options.revision)));
    });
  intelligence.command("hook").argument("<agent>").argument("<project>").option("--soul <id>")
    .description("Handle an opted-in SessionStart/Stop hook payload from stdin")
    .action(async (agent: string, project: string, options: { soul?: string }) =>
      json(await runHandoffHook(agentSource.parse(agent), project, JSON.parse(await input(524_288)), options.soul)));
}
