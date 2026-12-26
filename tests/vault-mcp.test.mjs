import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { GalaxyStore } from '../server/db.mjs';
import { sha256Text } from '../server/vault.mjs';
import { ROOT, apiClient, importFixtureSet, startTestServer, tempDir } from './helpers.mjs';

const MCP_STDIO = path.join(ROOT, 'server', 'mcp-stdio.mjs');

// Async spawn so the in-process test server can answer the stdio process's HTTP calls.
function runStdio(dataDir, messages, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MCP_STDIO], { env: { ...process.env, GALAXY_DATA_DIR: dataDir, GALAXY_OFFLINE: '1' } });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`stdio timed out after ${timeoutMs} ms; stderr: ${stderr}`));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ status: code, stdout, stderr });
    });
    child.stdin.write(`${messages.map((message) => JSON.stringify(message)).join('\n')}\n`);
    child.stdin.end();
  });
}

async function mcpHttpPost(url, body, token) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

function toolData(response) {
  const result = response?.result ?? response?.body?.result;
  assert.ok(result, `expected a tool result, got ${JSON.stringify(response)}`);
  const text = result.content?.[0]?.text ?? '';
  return { isError: Boolean(result.isError), text, json: result.isError ? null : JSON.parse(text) };
}

async function seedLibrary() {
  const server = await startTestServer();
  const api = apiClient(server.baseUrl);
  const imported = await importFixtureSet(server.app, api, 4);
  assert.equal(imported.finished.imported, 4);
  const library = (await api.get('/api/library')).body;
  const track = library.tracks.find((entry) => entry.title === 'First Light') || library.tracks[0];
  return { ...server, api, track, library };
}

test('vault: one-way generate, guarded two-way edit, hash loop prevention, tamper rejection, orphan report, and watcher', async () => {
  const { app, api, track, baseUrl } = await seedLibrary();
  try {
    app.store.setTrackLyrics(track.id, {
      plain: 'Line one\nLine two',
      syncedJson: JSON.stringify([
        { timeMs: 1000, text: 'Line one' },
        { timeMs: 2500, text: 'Line two' },
      ]),
      source: 'manual',
    });
    app.store.setLiked(track.id, true);
    app.store.recordPlay({ sessionId: 'vault-test-session-1', trackId: track.id, msPlayedDelta: 50000, completed: true });

    // One-way generate.
    const generated = await api.post('/api/vault/generate', {});
    assert.equal(generated.status, 200);
    assert.equal(generated.body.tracks, 4);
    assert.equal(generated.body.written, 4);
    assert.equal(generated.body.unchanged, 0);
    assert.equal(generated.body.orphanCount, 0);
    const note = (await api.get(`/api/vault/notes/${track.id}`)).body;
    assert.equal(note.generated, true);
    assert.ok(fs.existsSync(note.path), 'vault note written to disk');
    assert.ok(note.path.startsWith(app.store.vaultDir), 'note lives under the vault folder');
    const markdown = note.markdown;
    // Frontmatter fields required by the spec.
    for (const field of [
      'track_id',
      'file_path',
      'title',
      'artist',
      'album_artist',
      'album',
      'year',
      'track_number',
      'disc_number',
      'genre',
      'duration_sec',
      'format',
      'bitrate',
      'sample_rate',
      'play_count',
      'last_played',
      'liked',
      'ai_tags',
      'metadata_confidence',
      'needs_review',
    ]) {
      assert.match(markdown, new RegExp(`^${field}: `, 'm'), `frontmatter has ${field}`);
    }
    assert.match(markdown, new RegExp(`^track_id: ${track.id}$`, 'm'));
    assert.match(markdown, /^file_path: "[^"]+\.mp3"$/m);
    assert.match(markdown, /^play_count: 1$/m);
    assert.match(markdown, /^liked: true$/m);
    assert.match(markdown, /^last_played: "\d{4}-\d{2}-\d{2}T/m);
    assert.match(markdown, /^ai_tags: \[\]$/m);
    assert.match(markdown, /## Synced Lyrics\n\n\[00:01\.00\] Line one\n\[00:02\.50\] Line two/);
    assert.match(markdown, /## AI Notes/);
    assert.match(markdown, /## Listening Stats\n\n- Play count: 1/);
    assert.equal(fs.readFileSync(note.path, 'utf8'), markdown);

    // Re-generate is idempotent.
    const again = await api.post('/api/vault/generate', {});
    assert.equal(again.body.written, 0);
    assert.equal(again.body.unchanged, 4);

    // External edit: AI Notes and ai_tags are applied through the guarded path.
    const edited = markdown
      .replace('ai_tags: []', 'ai_tags: ["night", "calm"]')
      .replace('## AI Notes\n\n## Listening Stats', '## AI Notes\n\nGreat for late listening.\n\n## Listening Stats');
    assert.notEqual(edited, markdown);
    fs.writeFileSync(note.path, edited, 'utf8');
    const synced = await api.post('/api/vault/sync', {});
    assert.equal(synced.status, 200);
    assert.equal(synced.body.applied, 1);
    assert.equal(synced.body.unchanged, 3);
    assert.equal(synced.body.rejected, 0);
    const row = app.store.getVaultRow(track.id);
    assert.deepEqual(JSON.parse(row.ai_tags), ['night', 'calm']);
    assert.equal(row.ai_notes, 'Great for late listening.');
    // The canonical note is written back and its hash stored.
    const canonical = fs.readFileSync(note.path, 'utf8');
    assert.match(canonical, /^ai_tags: \["night", "calm"\]$/m);
    assert.match(canonical, /Great for late listening\./);
    assert.equal(app.store.getVaultHash(track.id), sha256Text(canonical), 'stored hash matches the canonical note');
    assert.ok(fs.existsSync(path.join(app.store.backupsDir, 'vault')), 'external edit backed up before apply');

    // Hash loop prevention: the next sync sees only stored hashes and changes nothing.
    const loopCheck = await api.post('/api/vault/sync', {});
    assert.equal(loopCheck.body.applied, 0);
    assert.equal(loopCheck.body.rejected, 0);
    assert.equal(loopCheck.body.unchanged, 4);
    assert.equal(app.store.getVaultRow(track.id).ai_notes, 'Great for late listening.', 'no second apply');
    const auditAfterLoop = app.store.listMcpAudit(50);
    assert.equal(auditAfterLoop.filter((entry) => entry.tool === 'vault_sync' && entry.result.includes('applied ai_tags ai_notes')).length, 1, 'edit applied exactly once');

    // Tamper: file_path is read-only, the note is rejected and left untouched.
    const tampered = canonical.replace(/^file_path: .*$/m, 'file_path: "Elsewhere/moved.mp3"');
    fs.writeFileSync(note.path, tampered, 'utf8');
    const rejected = await api.post('/api/vault/sync', {});
    assert.equal(rejected.body.rejected, 1);
    assert.equal(rejected.body.applied, 0);
    assert.match(rejected.body.items[0].reason, /tamper/);
    assert.equal(fs.readFileSync(note.path, 'utf8'), tampered, 'tampered note left for the user');
    assert.equal(app.store.getVaultRow(track.id).file_path, app.store.getTrackFile(track.id).file_path, 'database file_path unchanged');
    const auditAfterTamper = app.store.listMcpAudit(50);
    assert.ok(auditAfterTamper.some((entry) => entry.tool === 'vault_sync' && entry.status === 'rejected' && /tamper/i.test(entry.result)), 'tamper rejection audited');

    // Changing track_id is also read-only.
    const tamperedId = canonical.replace(/^track_id: \d+$/m, `track_id: ${track.id + 999}`);
    fs.writeFileSync(note.path, tamperedId, 'utf8');
    const rejectedId = await api.post('/api/vault/sync', {});
    assert.equal(rejectedId.body.rejected, 1);
    assert.match(rejectedId.body.items[0].reason, /tamper/);

    // Regenerate restores the canonical note and backs up the tampered file first.
    const restored = await api.post('/api/vault/generate', {});
    assert.equal(restored.body.written, 1);
    assert.ok(restored.body.backedUp >= 1, 'tampered file backed up before overwrite');
    assert.equal(fs.readFileSync(note.path, 'utf8'), canonical);

    // Orphans are reported and never deleted.
    const orphanDir = path.join(app.store.vaultDir, 'Artists', 'Ghost', 'Unknown');
    fs.mkdirSync(orphanDir, { recursive: true });
    const orphanPath = path.join(orphanDir, 'ghost.md');
    fs.writeFileSync(orphanPath, '---\ntrack_id: 999999\nfile_path: "x.mp3"\n---\n# Ghost\n', 'utf8');
    const withOrphan = await api.post('/api/vault/generate', {});
    assert.deepEqual(withOrphan.body.orphans, ['Artists/Ghost/Unknown/ghost.md']);
    assert.ok(fs.existsSync(orphanPath), 'orphan file is not deleted');
    const syncOrphan = await api.post('/api/vault/sync', {});
    assert.equal(syncOrphan.body.orphanCount, 1);

    // Watcher: an external edit is picked up after the debounce when watching is on.
    const watching = await api.patch('/api/settings', { vaultWatcher: true });
    assert.equal(watching.body.vaultWatcher, true);
    const watchEdit = canonical.replace('Great for late listening.', 'Watcher picked this up.');
    fs.writeFileSync(note.path, watchEdit, 'utf8');
    const deadline = Date.now() + 6000;
    let watched = false;
    while (Date.now() < deadline) {
      if (app.store.getVaultRow(track.id).ai_notes === 'Watcher picked this up.') {
        watched = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    assert.equal(watched, true, 'watcher synced the external edit');
    const watcherAudit = app.store.listMcpAudit(80);
    assert.ok(watcherAudit.some((entry) => entry.transport === 'watcher' && entry.status === 'ok'), 'watcher sync audited');
  } finally {
    await app.close();
  }
});

test('MCP stdio: JSON-RPC transcript, tools, resources, dry run, permission denied, and app-not-running playback', async () => {
  const { app, api, track, baseUrl } = await seedLibrary();
  try {
    await api.post('/api/vault/generate', {});
    const searchWord = track.title.split(/\s+/)[0].toLowerCase();
    const messages = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'galaxy-test', version: '1.0' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'resources/list' },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'search_library', arguments: { query: searchWord } } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_track_markdown', arguments: { track_id: track.id } } },
      { jsonrpc: '2.0', id: 6, method: 'resources/read', params: { uri: `music://vault/${track.id}` } },
      { jsonrpc: '2.0', id: 7, method: 'resources/read', params: { uri: 'music://library/summary' } },
      { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'update_track_metadata', arguments: { track_id: track.id, fields: { genre: 'Preview Genre' }, dry_run: true } } },
      { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'update_track_metadata', arguments: { track_id: track.id, fields: { genre: 'Preview Genre' } } } },
      { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'control_playback', arguments: { action: 'play', track_id: track.id } } },
      { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'import_inbox_scan', arguments: { dry_run: true } } },
      { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'get_now_playing', arguments: {} } },
      { jsonrpc: '2.0', id: 13, method: 'nope/unknown' },
      { jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'update_track_markdown', arguments: { track_id: track.id, markdown_content: 'no frontmatter' } } },
    ];
    const child = await runStdio(app.store.dataDir, messages, 30000);
    assert.equal(child.status, 0, `stdio exited cleanly: ${child.stderr}`);
    const lines = child.stdout.trim().split('\n').filter(Boolean);
    assert.equal(lines.length, messages.length - 1, 'one response per request; notifications get no response');
    const transcript = lines.map((line) => JSON.parse(line));
    const byId = Object.fromEntries(transcript.map((message) => [message.id, message]));
    assert.equal(byId[1].result.serverInfo.name, 'galaxy-music-library');
    assert.equal(byId[1].result.protocolVersion, '2025-06-18');
    assert.ok(byId[1].result.capabilities.tools && byId[1].result.capabilities.resources);

    // Tools and resources lists.
    const toolNames = byId[2].result.tools.map((tool) => tool.name).sort();
    assert.deepEqual(toolNames, [
      'batch_update_metadata',
      'control_playback',
      'enrich_track',
      'explain_metadata',
      'get_listening_history',
      'get_now_playing',
      'get_track_markdown',
      'import_inbox_scan',
      'manage_playlist',
      'quality_report',
      'research_track',
      'search_library',
      'set_equalizer',
      'update_track_markdown',
      'update_track_metadata',
      'upgrade_candidates',
    ]);
    for (const tool of byId[2].result.tools) assert.equal(tool.inputSchema.type, 'object');
    assert.deepEqual(
      byId[3].result.resources.map((resource) => resource.uri).sort(),
      ['music://library/summary', 'music://player/now-playing', 'music://playlists', 'music://stats/summary', 'music://vault/{track_id}'],
    );

    // search_library uses FTS metadata and lyrics.
    const search = toolData(byId[4]);
    assert.equal(search.isError, false);
    assert.ok(search.json.total >= 1, `search for ${searchWord} found ${search.json.total} matches`);
    assert.ok(search.json.tracks.some((entry) => entry.id === track.id), 'search finds the seeded track');

    // get_track_markdown and the vault resource.
    const noteTool = toolData(byId[5]);
    assert.equal(noteTool.isError, false);
    assert.match(noteTool.json.markdown, new RegExp(`^track_id: ${track.id}$`, 'm'));
    assert.match(byId[6].result.contents[0].text, /## Listening Stats/);
    assert.equal(byId[6].result.contents[0].mimeType, 'text/markdown');
    const summary = JSON.parse(byId[7].result.contents[0].text);
    assert.equal(summary.tracks, 4);
    assert.equal(summary.albums >= 1, true);

    // Dry run works with read-only permission; a real write is denied by default.
    const dryRun = toolData(byId[8]);
    assert.equal(dryRun.isError, false);
    assert.equal(dryRun.json.dry_run, true);
    assert.equal(dryRun.json.changed, true);
    assert.equal(dryRun.json.diff[0].field, 'genre');
    const denied = toolData(byId[9]);
    assert.equal(denied.isError, true);
    assert.match(denied.text, /Permission denied: write tools are off/);

    // Playback needs permission first; after enabling it the backend reports that no app window answered.
    const playDenied = toolData(byId[10]);
    assert.equal(playDenied.isError, true);
    assert.match(playDenied.text, /Permission denied: playback control is off/);

    // import_inbox_scan dry run, get_now_playing saved session, protocol and tool errors.
    const inbox = toolData(byId[11]);
    assert.equal(inbox.isError, false);
    assert.equal(inbox.json.dry_run, true);
    const nowPlaying = toolData(byId[12]);
    assert.equal(nowPlaying.json.app_running, false);
    assert.equal(nowPlaying.json.source, 'saved-session');
    assert.equal(byId[13].error.code, -32601);
    const badMarkdown = toolData(byId[14]);
    assert.equal(badMarkdown.isError, true);
    assert.match(badMarkdown.text, /frontmatter|Permission denied/);

    // If the backend HTTP session is reachable and the HTTP internal channel is used, the token matches.
    const check = await fetch(`${baseUrl}/api/mcp/internal/now-playing`, { headers: { Authorization: 'Bearer wrong' } });
    assert.equal(check.status, 401);

    // Audit log records stdio calls.
    const audit = (await api.get('/api/mcp/audit?limit=50')).body.entries;
    assert.ok(audit.some((entry) => entry.transport === 'stdio' && entry.tool === 'search_library' && entry.status === 'ok'));
    assert.ok(audit.some((entry) => entry.transport === 'stdio' && entry.tool === 'update_track_metadata' && entry.status === 'denied'));
    assert.ok(audit.some((entry) => entry.transport === 'stdio' && entry.tool === 'control_playback' && entry.status === 'denied'));

    // With playback permission on and no app window answering, playback returns a clear "not open" error.
    await api.patch('/api/settings', { mcpPlaybackEnabled: true });
    const playback = await mcpHttpCallBelow(app, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'control_playback', arguments: { action: 'play', track_id: track.id } } });
    const playbackResult = toolData(playback);
    assert.equal(playbackResult.isError, true);
    assert.match(playbackResult.text, /not open/i);
  } finally {
    await app.close();
  }
});

// Helper: call the in-process MCP HTTP transport with the stored token.
async function mcpHttpCallBelow(app, message) {
  const status = app.mcpHttp.status();
  assert.equal(status.running, true);
  const token = app.store.getMcpToken();
  return mcpHttpPost(status.url, message, token);
}

test('MCP HTTP loopback: auth denied without token, write permission, metadata write with rollback, vault edit guards, playlist, token rotation, config merge backup', async () => {
  const { app, api, track } = await seedLibrary();
  try {
    await api.post('/api/vault/generate', {});
    const status = (await api.get('/api/mcp/status')).body;
    assert.equal(status.http.running, true);
    assert.match(status.http.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    assert.equal(status.http.host, '127.0.0.1');
    assert.ok(status.token.length >= 32, 'token generated locally');
    assert.equal(status.writeEnabled, false);
    assert.equal(status.playbackEnabled, false);
    assert.equal(status.binaryPath, MCP_STDIO);
    assert.match(status.snippets.claude, /"galaxy"/);
    assert.match(status.snippets.codex, /\[mcp_servers\.galaxy\]/);
    assert.match(status.snippets.chatgpt, /Secure MCP Tunnel/);
    assert.equal(status.vault.notes, 4);
    const url = status.http.url;
    const token = status.token;

    // Auth: missing and wrong tokens are refused with 401.
    const noToken = await mcpHttpPost(url, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal(noToken.status, 401);
    assert.equal(noToken.body.error.code, 'unauthorized');
    const wrongToken = await mcpHttpPost(url, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'not-the-token');
    assert.equal(wrongToken.status, 401);
    const getMethod = await fetch(url, { method: 'GET', headers: { Authorization: `Bearer ${token}` } });
    assert.equal(getMethod.status, 405);

    // Authorized initialize + tools/list.
    const init = await mcpHttpPost(url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, token);
    assert.equal(init.status, 200);
    assert.equal(init.body.result.serverInfo.name, 'galaxy-music-library');
    const listed = await mcpHttpPost(url, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, token);
    assert.equal(listed.body.result.tools.length, 16);

    // Write tools denied while write permission is off.
    const denied = await mcpHttpPost(
      url,
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'update_track_metadata', arguments: { track_id: track.id, fields: { genre: 'Ambient' } } } },
      token,
    );
    assert.equal(toolData(denied).isError, true);
    assert.match(toolData(denied).text, /Permission denied/);

    // Enable write tools in Settings; the original genre is captured for rollback.
    const originalGenre = app.store.getTrack(track.id).genre;
    const patched = await api.patch('/api/settings', { mcpWriteEnabled: true });
    assert.equal(patched.body.mcpWriteEnabled, true);
    const write = await mcpHttpPost(
      url,
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'update_track_metadata', arguments: { track_id: track.id, fields: { genre: 'Ambient Test', year: 1999 } } },
      },
      token,
    );
    const writeData = toolData(write);
    assert.equal(writeData.isError, false);
    assert.equal(writeData.json.changed, true);
    assert.match(writeData.json.batch_id, /^mb-/);
    assert.ok(writeData.json.backup_path && fs.existsSync(writeData.json.backup_path), 'audio backup file written');
    assert.equal(app.store.getTrack(track.id).genre, 'Ambient Test');
    assert.equal(app.store.getTrack(track.id).year, 1999);
    // The vault note was regenerated with the new metadata.
    const noteAfterWrite = (await api.get(`/api/vault/notes/${track.id}`)).body.markdown;
    assert.match(noteAfterWrite, /^genre: "Ambient Test"$/m);
    assert.match(noteAfterWrite, /^year: 1999$/m);
    // Rollback through the metadata undo journal restores the old values.
    const rollback = await api.post(`/api/metadata/batches/${writeData.json.batch_id}/rollback`, {});
    assert.equal(rollback.status, 200);
    assert.equal(rollback.body.rolledBack, 1);
    assert.equal(app.store.getTrack(track.id).genre, originalGenre, 'rollback restored the genre');

    // Batch preview (dry run) and apply through one batch.
    const batchPreview = await mcpHttpPost(
      url,
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'batch_update_metadata', arguments: { operations: [{ track_id: track.id, fields: { genre: 'Drone' } }], dry_run: true } } },
      token,
    );
    const preview = toolData(batchPreview);
    assert.equal(preview.isError, false);
    assert.equal(preview.json.dry_run, true);
    assert.equal(preview.json.results[0].diff[0].to, 'Drone');
    assert.equal(app.store.getTrack(track.id).genre, originalGenre, 'dry run did not write');
    const batchApply = await mcpHttpPost(
      url,
      { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'batch_update_metadata', arguments: { operations: [{ track_id: track.id, fields: { genre: 'Drone' } }], dry_run: false } } },
      token,
    );
    const applied = toolData(batchApply);
    assert.equal(applied.isError, false);
    assert.equal(applied.json.results[0].changed, true);
    assert.equal(app.store.getTrack(track.id).genre, 'Drone');
    await api.post(`/api/metadata/batches/${applied.json.batch_id}/rollback`, {});

    // Vault note write via MCP: editable fields apply; read-only tamper is rejected.
    const note = (await api.get(`/api/vault/notes/${track.id}`)).body;
    const edited = note.markdown.replace('ai_tags: []', 'ai_tags: ["mcp"]').replace('## AI Notes\n\n## Listening Stats', '## AI Notes\n\nEdited through MCP.\n\n## Listening Stats');
    const noteWrite = await mcpHttpPost(
      url,
      { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'update_track_markdown', arguments: { track_id: track.id, markdown_content: edited } } },
      token,
    );
    const noteWriteData = toolData(noteWrite);
    assert.equal(noteWriteData.isError, false);
    assert.equal(noteWriteData.json.changed, true);
    assert.deepEqual(app.store.getVaultRow(track.id).ai_tags ? JSON.parse(app.store.getVaultRow(track.id).ai_tags) : [], ['mcp']);
    assert.equal(app.store.getVaultRow(track.id).ai_notes, 'Edited through MCP.');
    assert.ok(noteWriteData.json.backup_path && fs.existsSync(noteWriteData.json.backup_path), 'vault note backup kept');
    const tamperedNote = note.markdown.replace(/^file_path: .*$/m, 'file_path: "Elsewhere/stolen.mp3"');
    const noteTamper = await mcpHttpPost(
      url,
      { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'update_track_markdown', arguments: { track_id: track.id, markdown_content: tamperedNote } } },
      token,
    );
    const tamperData = toolData(noteTamper);
    assert.equal(tamperData.isError, true);
    assert.match(tamperData.text, /file_path is read-only/);

    // Playlist management.
    const playlistCreate = await mcpHttpPost(
      url,
      { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'manage_playlist', arguments: { action: 'create', playlist_name: 'MCP mix', track_ids: [track.id] } } },
      token,
    );
    const created = toolData(playlistCreate);
    assert.equal(created.isError, false);
    assert.equal(created.json.playlist.name, 'MCP mix');
    assert.equal(created.json.added, 1);
    const playlistList = await mcpHttpPost(url, { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'manage_playlist', arguments: { action: 'list' } } }, token);
    assert.ok(toolData(playlistList).json.playlists.some((playlist) => playlist.name === 'MCP mix'));

    // Playback permission: denied when off; enabled but no window: clear not-open error.
    await api.patch('/api/settings', { mcpWriteEnabled: false, mcpPlaybackEnabled: false });
    const eqDenied = await mcpHttpPost(url, { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'set_equalizer', arguments: { preset_name: 'Bass' } } }, token);
    assert.match(toolData(eqDenied).text, /Permission denied: playback control is off/);
    await api.patch('/api/settings', { mcpPlaybackEnabled: true });
    const eqNoApp = await mcpHttpPost(url, { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'set_equalizer', arguments: { preset_name: 'Bass' } } }, token);
    assert.equal(toolData(eqNoApp).isError, true);
    assert.match(toolData(eqNoApp).text, /not open/i);
    assert.equal(app.store.getEqState().presetName, 'Flat', 'EQ not changed when no window answered');
    const badPreset = await mcpHttpPost(url, { jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'set_equalizer', arguments: { preset_name: 'Nope' } } }, token);
    assert.match(toolData(badPreset).text, /preset was not found/i);

    // Token regeneration invalidates the old token.
    const rotated = await api.post('/api/mcp/token/regenerate', {});
    assert.equal(rotated.status, 200);
    assert.notEqual(rotated.body.token, token);
    const oldTokenCall = await mcpHttpPost(url, { jsonrpc: '2.0', id: 14, method: 'ping' }, token);
    assert.equal(oldTokenCall.status, 401);
    const newTokenCall = await mcpHttpPost(url, { jsonrpc: '2.0', id: 15, method: 'ping' }, rotated.body.token);
    assert.equal(newTokenCall.status, 200);

    // Config merge: backup first, keep other servers and keys, refuse invalid JSON.
    const cfgDir = tempDir('galaxy-mcp-config-');
    const cfgPath = path.join(cfgDir, 'claude_desktop_config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'other-mcp' } } }), 'utf8');
    const merged = await api.post('/api/mcp/merge-config', { client: 'claude', path: cfgPath });
    assert.equal(merged.status, 200);
    assert.equal(merged.body.created, false);
    assert.ok(merged.body.backupPath && fs.existsSync(merged.body.backupPath), 'config backup written');
    assert.deepEqual(JSON.parse(fs.readFileSync(merged.body.backupPath, 'utf8')), { theme: 'dark', mcpServers: { other: { command: 'other-mcp' } } });
    const mergedJson = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.equal(mergedJson.theme, 'dark');
    assert.equal(mergedJson.mcpServers.other.command, 'other-mcp');
    assert.equal(mergedJson.mcpServers.galaxy.command, process.execPath);
    assert.deepEqual(mergedJson.mcpServers.galaxy.args, [MCP_STDIO]);
    assert.deepEqual(mergedJson.mcpServers.galaxy.env, { GALAXY_DATA_DIR: app.store.dataDir });
    const badPath = path.join(cfgDir, 'broken.json');
    fs.writeFileSync(badPath, '{ not json', 'utf8');
    const badMerge = await api.post('/api/mcp/merge-config', { client: 'cursor', path: badPath });
    assert.equal(badMerge.status, 400);
    assert.equal(badMerge.body.error.code, 'invalid_config');
    assert.equal(fs.readFileSync(badPath, 'utf8'), '{ not json', 'invalid config left unchanged');
    const badClient = await api.post('/api/mcp/merge-config', { client: 'chatgpt' });
    assert.equal(badClient.status, 400);

    // Audit log captured permission and permission changes.
    const audit = (await api.get('/api/mcp/audit?limit=100')).body.entries;
    assert.ok(audit.some((entry) => entry.transport === 'http' && entry.tool === 'update_track_metadata' && entry.status === 'denied'));
    assert.ok(audit.some((entry) => entry.transport === 'http' && entry.tool === 'update_track_metadata' && entry.status === 'ok'));
    assert.ok(audit.some((entry) => entry.transport === 'http' && entry.tool === 'update_track_markdown' && entry.status === 'ok'));
    assert.ok(audit.some((entry) => entry.transport === 'http' && entry.tool === 'control_playback' || entry.tool === 'set_equalizer'));
    assert.ok(audit.some((entry) => entry.tool === 'mcp_token_rotate' && entry.status === 'ok'), 'rotating the token writes an audit line');
    assert.ok(audit.every((entry) => !JSON.stringify(entry).includes(token)), 'audit log never contains the old token');
    assert.ok(audit.every((entry) => !JSON.stringify(entry).includes(rotated.body.token)), 'audit log never contains the new token');

    // Doctor reports vault folder and MCP status.
    const doctor = (await api.get('/api/doctor')).body;
    assert.equal(doctor.folders.vault.path, app.store.vaultDir);
    assert.match(doctor.mcp.stdio, /mcp-stdio\.mjs$/);
    assert.match(doctor.mcp.http, /127\.0\.0\.1/);
    assert.equal(doctor.mcp.writeEnabled, false);
  } finally {
    await app.close();
  }
});

test('vault sync persists edits across restart; standalone stdio works with the app closed', async () => {
  const dataDir = tempDir('galaxy-vault-closed-');
  let server = await startTestServer({ dataDir });
  const api = apiClient(server.baseUrl);
  const imported = await importFixtureSet(server.app, api, 2);
  assert.equal(imported.finished.imported, 2);
  const track = (await api.get('/api/library')).body.tracks[0];
  await api.post('/api/vault/generate', {});
  const note = (await api.get(`/api/vault/notes/${track.id}`)).body;
  fs.writeFileSync(note.path, note.markdown.replace('## AI Notes\n\n## Listening Stats', '## AI Notes\n\nOffline note.\n\n## Listening Stats'), 'utf8');
  const synced = await api.post('/api/vault/sync', {});
  assert.equal(synced.body.applied, 1);
  await server.app.close();

  // App (backend) is closed: stdio still reads the DB and reports playback as not running.
  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_track_markdown', arguments: { track_id: track.id } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'control_playback', arguments: { action: 'pause' } } },
  ];
  const child = await runStdio(dataDir, messages, 20000);
  assert.equal(child.status, 0, child.stderr);
  const transcript = child.stdout.trim().split('\n').map((line) => JSON.parse(line));
  const byId = Object.fromEntries(transcript.map((message) => [message.id, message]));
  const noteResult = toolData(byId[2]);
  assert.equal(noteResult.isError, false);
  assert.match(noteResult.json.markdown, /Offline note\./);
  // Playback needs permission first (write/playback settings default off in this fresh data dir).
  const playback = toolData(byId[3]);
  assert.equal(playback.isError, true);
  assert.match(playback.text, /Permission denied: playback control is off/);

  // Enable playback, then with the app still closed the error is the clear app-not-running message.
  const store = new GalaxyStore(dataDir);
  store.setSetting('mcpPlaybackEnabled', '1');
  store.close();
  const child2 = await runStdio(dataDir, [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'control_playback', arguments: { action: 'pause' } } }], 20000);
  assert.equal(child2.status, 0, child2.stderr);
  const closedResult = toolData(JSON.parse(child2.stdout.trim()));
  assert.equal(closedResult.isError, true);
  assert.match(closedResult.text, /not open/i);
  assert.equal(closedResult.text, 'Galaxy Music Library is not open. Open the app, then try the playback command again.');

  // Restart: vault edit and audit entries persisted in SQLite.
  server = await startTestServer({ dataDir });
  try {
    const restored = (await apiClient(server.baseUrl).get('/api/vault/status')).body;
    assert.equal(restored.tracks, 2);
    const reopened = server.app.store.getVaultRow(track.id);
    assert.equal(reopened.ai_notes, 'Offline note.');
    const audit = server.app.store.listMcpAudit(100);
    assert.ok(audit.some((entry) => entry.transport === 'stdio' && entry.tool === 'control_playback' && entry.status === 'denied'));
    assert.ok(audit.some((entry) => entry.transport === 'stdio' && entry.tool === 'control_playback' && entry.status === 'error'));
  } finally {
    await server.app.close();
  }
});
