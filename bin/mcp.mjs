#!/usr/bin/env node
// Thin loader: resolves package root from this file's location (NOT process.cwd()),
// then registers the tsx loader for src/mcp/server.ts so the bin works from any directory
// after `pnpm link --global`.

import { fileURLToPath } from 'url';
import path from 'path';
import { spawn } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');

const tsxLoader = import.meta.resolve('tsx');
const mcpEntry = path.join(pkgRoot, 'src', 'mcp', 'server.ts');

// stdio: 'inherit' is required for the MCP stdio transport — stdout/stdin are
// the JSON-RPC channel; do not redirect them.
const child = spawn(
  process.execPath,
  ['--import', tsxLoader, mcpEntry, ...process.argv.slice(2)],
  { stdio: 'inherit' }
);

child.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
