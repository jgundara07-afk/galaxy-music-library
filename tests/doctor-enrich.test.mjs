import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { GalaxyStore } from '../server/db.mjs';
import { buildDoctorReport } from '../server/doctor.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-doctor-'));
}

function withEnv(vars, fn) {
  const saved = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
  const restore = () => {
    for (const key of Object.keys(vars)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  };
  let result;
  try {
    result = fn();
  } catch (error) {
    restore();
    throw error;
  }
  if (result && typeof result.then === 'function') return result.finally(restore);
  restore();
  return result;
}

async function withEnvAsync(vars, fn) {
  const saved = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(vars)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function startMockModel(handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const reply = handler(url.pathname);
      if (reply === null) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end('{}');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply));
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise((done) => server.close(done)) });
    });
  });
}

test('doctor: fpcalc, local model and AcoustID missing show exact hints; core still ok', async () => {
  const dataDir = tempDir();
  const store = new GalaxyStore(dataDir);
  try {
    await withEnvAsync({ GALAXY_FPCALC: undefined, GALAXY_ACOUSTID_KEY: undefined }, async () => {
      store.setSetting('researchEndpoint', 'http://127.0.0.1:9');
      store.setSetting('researchModel', '');
      const report = await buildDoctorReport(store, { version: '0.2.0', modelTimeoutMs: 400 });
      assert.equal(report.ok, true, 'doctor is still ok without fpcalc or a model');
      assert.equal(report.version, '0.2.0');
      assert.equal(report.schemaVersion, 9);
      assert.equal(report.fpcalc.found, false);
      assert.match(report.fpcalc.hint, /Chromaprint/);
      assert.match(report.fpcalc.hint, /fpcalc\.exe/);
      assert.equal(report.research.found, false);
      assert.ok(report.research.error, 'missing model reports a reason');
      assert.match(report.research.hint, /Ollama/);
      assert.match(report.research.hint, /llama\.cpp/);
      assert.equal(report.research.degraded, true);
      assert.equal(report.acoustid.configured, false);
      assert.match(report.acoustid.hint, /acoustid\.org/);
      assert.equal(report.modes.length, 3);
      assert.ok(report.modes.some((line) => /Research:/.test(line) && /Degraded/.test(line)), 'degraded research mode labeled');
      assert.ok(report.modes.some((line) => /Fingerprinting: off/.test(line) && /Degraded/.test(line)), 'degraded fingerprint mode labeled');
      assert.ok(report.modes.some((line) => /AcoustID lookup: off/.test(line)));
    });
  } finally {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('doctor: fpcalc, Ollama-style local model and AcoustID found show ready states', async () => {
  const dataDir = tempDir();
  const binDir = tempDir();
  const fakeFpcalc = path.join(binDir, 'fpcalc');
  fs.writeFileSync(fakeFpcalc, '#!/bin/sh\necho "fpcalc version 1.5.1 fake"\n', { mode: 0o755 });
  const model = await startMockModel((pathname) => (pathname === '/api/tags' ? { models: [{ name: 'qwen2.5:7b-instruct' }, { name: 'llama3.2:3b' }] } : null));
  const store = new GalaxyStore(dataDir);
  try {
    await withEnvAsync({ GALAXY_FPCALC: fakeFpcalc, GALAXY_ACOUSTID_KEY: 'test-key-not-real' }, async () => {
      store.setSetting('researchEndpoint', model.url);
      store.setSetting('researchModel', 'qwen2.5:7b-instruct');
      const report = await buildDoctorReport(store, { version: '0.2.0', modelTimeoutMs: 1000 });
      assert.equal(report.ok, true);
      assert.equal(report.fpcalc.found, true);
      assert.match(report.fpcalc.version, /fpcalc version 1\.5\.1/);
      assert.equal(report.fpcalc.hint, null);
      assert.equal(report.research.found, true);
      assert.equal(report.research.modelFound, true);
      assert.deepEqual(report.research.models, ['qwen2.5:7b-instruct', 'llama3.2:3b']);
      assert.equal(report.research.degraded, false);
      assert.equal(report.research.hint, null);
      assert.equal(report.acoustid.configured, true);
      assert.equal(report.acoustid.source, 'env');
      assert.ok(report.modes.some((line) => /Research: local model ready \(qwen2\.5:7b-instruct/.test(line)));
      assert.ok(report.modes.some((line) => /Fingerprinting: fpcalc ready/.test(line)));
      assert.ok(report.modes.some((line) => /AcoustID lookup: key configured/.test(line)));
      assert.ok(!JSON.stringify(report).includes('test-key-not-real'), 'the AcoustID key value is never printed');
    });
  } finally {
    store.close();
    await model.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(binDir, { recursive: true, force: true });
  }
});

test('doctor: llama.cpp-style OpenAI endpoint works and an unlisted model is flagged', async () => {
  const dataDir = tempDir();
  const model = await startMockModel((pathname) => (pathname === '/v1/models' ? { data: [{ id: 'llama-3.2-3b-instruct' }] } : null));
  const store = new GalaxyStore(dataDir);
  try {
    await withEnvAsync({ GALAXY_FPCALC: undefined, GALAXY_ACOUSTID_KEY: undefined }, async () => {
      store.setSetting('researchEndpoint', model.url);
      store.setSetting('researchModel', 'llama-3.2-3b-instruct');
      const ready = await buildDoctorReport(store, { modelTimeoutMs: 1000 });
      assert.equal(ready.research.found, true);
      assert.equal(ready.research.modelFound, true);
      assert.equal(ready.research.degraded, false);
      store.setSetting('researchModel', 'not-installed-model');
      const missingModel = await buildDoctorReport(store, { modelTimeoutMs: 1000 });
      assert.equal(missingModel.research.found, true);
      assert.equal(missingModel.research.modelFound, false);
      assert.equal(missingModel.research.degraded, true);
      assert.match(missingModel.research.hint, /not-installed-model/);
    });
  } finally {
    store.close();
    await model.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
