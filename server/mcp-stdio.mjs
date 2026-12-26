#!/usr/bin/env node
/**
 * Galaxy Music Library MCP server for local stdio clients (Claude Desktop, Cursor, Codex).
 *
 * Reads JSON-RPC 2.0 lines on stdin and writes responses on stdout. Database tools
 * work while the Galaxy window is closed; playback tools talk to the running app
 * through the loopback backend and return a clear "app not running" error otherwise.
 *
 * Data folder: GALAXY_DATA_DIR, or the same platform default the app uses.
 */
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GalaxyStore, platformDataDir } from './db.mjs';
import { MetadataService } from './metadata.mjs';
import { createMcpHandler, createHttpBackend } from './mcp.mjs';

export function openStdioMcp(dataDir = platformDataDir()) {
  const store = new GalaxyStore(dataDir);
  const metadata = new MetadataService(store);
  const backend = createHttpBackend(store);
  const handler = createMcpHandler({ store, metadata, backend, offline: process.env.GALAXY_OFFLINE === '1' });
  return { store, handler };
}

export function runStdio() {
  const { store, handler } = openStdioMcp();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();
  rl.on('line', (line) => {
    if (!line.trim()) return;
    chain = chain.then(async () => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error.' } })}\n`);
        return;
      }
      const responses = [];
      if (Array.isArray(message)) {
        for (const item of message) {
          const response = await handler.handle(item, { transport: 'stdio' });
          if (response) responses.push(response);
        }
      } else {
        const response = await handler.handle(message, { transport: 'stdio' });
        if (response) responses.push(response);
      }
      if (responses.length > 0) {
        process.stdout.write(`${JSON.stringify(Array.isArray(message) ? responses : responses[0])}\n`);
      }
    });
  });
  rl.on('close', () => {
    chain.finally(() => {
      try {
        store.close();
      } catch {
        // already closed
      }
      process.exit(0);
    });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    runStdio();
  } catch (error) {
    process.stderr.write(`Galaxy MCP server failed to start: ${error?.stack || error?.message || error}\n`);
    process.exit(1);
  }
}
