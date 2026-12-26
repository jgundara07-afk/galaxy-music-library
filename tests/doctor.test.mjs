import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { apiClient, startTestServer } from './helpers.mjs';

test('doctor health reports database, folders, and tools', async () => {
  const { app, dataDir, baseUrl } = await startTestServer();
  const api = apiClient(baseUrl);
  try {
    const report = (await api.get('/api/doctor')).body;
    assert.equal(report.app, 'Galaxy Music Library');
    assert.equal(report.database.exists, true);
    assert.equal(report.database.journalMode, 'wal');
    assert.ok(report.database.busyTimeout >= 5000);
    assert.equal(report.folders.data.path, dataDir);
    assert.equal(report.folders.library.exists, true);
    assert.equal(report.tools.ffmpeg.found, true);
    assert.equal(report.tools.ffprobe.found, true);
    assert.match(String(report.tools.ffmpeg.version), /ffmpeg version/i);
    assert.equal(report.convertToMp3, false);
    assert.equal(report.ok, true);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
