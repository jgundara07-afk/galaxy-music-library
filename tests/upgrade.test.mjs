import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { GalaxyStore, SCHEMA_VERSION } from '../server/db.mjs';
import { createGalaxyServer } from '../server/index.mjs';
import { apiClient, tempDir } from './helpers.mjs';
import { resolveTool, sha256File } from '../server/tools.mjs';
import { analyzeTrackQuality } from '../server/quality.mjs';
import {
  computeStorageBudget,
  computeUpgradeQueue,
  checkUpgradeMatch,
  replaceTrackAsset,
  undoReplacement,
  wishlistCsv,
} from '../server/upgrade.mjs';
import { baseTitle, compareFingerprints, evaluateMatch, versionSignature } from '../server/upgradeMatch.mjs';

const temp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `galaxy-upgrade-${name}-`));

function makeAudio(dir, { name, duration = 6, tone = 440, noise = true, title = 'Track 47', artist = 'Nova Vale', album = 'First Light' }) {
  const ffmpeg = resolveTool('ffmpeg');
  if (!fs.existsSync(ffmpeg)) return null;
  const wav = path.join(dir, `${name}.wav`);
  const inputs = ['-f', 'lavfi', '-i', `sine=frequency=${tone}:duration=${duration}:sample_rate=44100`];
  if (noise) inputs.push('-f', 'lavfi', '-i', `anoisesrc=color=pink:amplitude=0.22:duration=${duration}:sample_rate=44100`);
  const filter = noise ? '[0:a][1:a]amix=inputs=2:normalize=0,volume=0.8[a]' : '[0:a]volume=0.8[a]';
  const wavResult = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...inputs, '-filter_complex', filter, '-map', '[a]', '-ac', '2', '-c:a', 'pcm_s16le', wav], { encoding: 'utf8', timeout: 30000 });
  assert.equal(wavResult.status, 0, `wav fixture: ${wavResult.stderr}`);
  const tags = ['-metadata', `title=${title}`, '-metadata', `artist=${artist}`, '-metadata', `album=${album}`];
  const flac = path.join(dir, `${name}.flac`);
  const flacResult = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', wav, ...tags, '-c:a', 'flac', flac], { encoding: 'utf8', timeout: 30000 });
  assert.equal(flacResult.status, 0, `flac fixture: ${flacResult.stderr}`);
  const mp3 = path.join(dir, `${name}.mp3`);
  const mp3Result = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', wav, ...tags, '-c:a', 'libmp3lame', '-b:a', '128k', mp3], { encoding: 'utf8', timeout: 30000 });
  assert.equal(mp3Result.status, 0, `mp3 fixture: ${mp3Result.stderr}`);
  return { wav, flac, mp3 };
}

function managedCopy(store, sourcePath, name) {
  const dir = path.join(store.libraryDir, 'Nova Vale', 'First Light');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, name);
  fs.copyFileSync(sourcePath, dest);
  return dest;
}

function insertTrackWithFile(store, { title='Track 47', artist='Nova Vale', album='First Light', file, format='mp3', durationMs=6000, trackNumber=1, notes=null, isrc=null, mb=null, versionType='unknown', liked=false, genre=null }) {
  const artistId = store.getOrCreateArtist(artist);
  const albumId = store.getOrCreateAlbum(album, artistId, 2021);
  const trackId = store.insertTrack({
    title,
    artistId,
    albumId,
    albumArtist: artist,
    trackNumber,
    year: 2021,
    genre,
    durationMs,
    filePath: file,
    fileHash: makeHash(file),
    sourceHash: `src-${makeHash(file)}`,
    format,
    bitrate: format === 'mp3' ? 128000 : 900000,
    sampleRate: 44100,
    sizeBytes: fs.statSync(file).size,
    sourceType: 'local',
    originalName: path.basename(file),
  });
  if (notes) store.db.prepare('UPDATE tracks SET ai_notes = ? WHERE id = ?').run(notes, trackId);
  if (isrc) store.db.prepare('UPDATE tracks SET isrc = ? WHERE id = ?').run(isrc, trackId);
  if (mb) store.db.prepare('UPDATE tracks SET musicbrainz_recording_id = ? WHERE id = ?').run(mb, trackId);
  if (versionType && versionType !== 'unknown') store.db.prepare('UPDATE tracks SET version_type = ? WHERE id = ?').run(versionType, trackId);
  if (liked) store.db.prepare('UPDATE tracks SET liked = 1 WHERE id = ?').run(trackId);
  return trackId;
}

let hashCounter = 0;
function makeHash(file) {
  hashCounter += 1;
  return `${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}-${hashCounter}`;
}

function retag(ffmpegDir, src, dest, { title, artist, album = 'First Light' }) {
  const ffmpeg = resolveTool('ffmpeg');
  const out = path.join(ffmpegDir, dest);
  const res = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-c', 'copy', '-metadata', `title=${title}`, '-metadata', `artist=${artist}`, '-metadata', `album=${album}`, out], { encoding: 'utf8', timeout: 30000 });
  assert.equal(res.status, 0, `retag fixture: ${res.stderr}`);
  return out;
}

function addQuality(store, trackId, label, { sourceCeiling = 'unknown' } = {}) {
  store.db
    .prepare(
      `INSERT INTO track_quality (track_id, codec, container, bit_depth, sample_rate, bitrate, source_ceiling, quality_label, transformations_json, spectral_confidence, analyzed_at, quality_notes)
       VALUES (?, ?, ?, 16, 44100, 128000, ?, ?, '[]', 'inconclusive', ?, ?)`,
    )
    .run(trackId, label === 'verified_lossless' ? 'flac' : 'mp3', label === 'verified_lossless' ? 'flac' : 'mp3', sourceCeiling, label, new Date().toISOString(), `Stored ${label} evidence.`);
}

function addPlays(store, trackId, count) {
  for (let i = 0; i < count; i += 1) {
    store.db
      .prepare("INSERT INTO plays (session_id, track_id, started_at, updated_at, ms_played, completed, counted) VALUES (?, ?, ?, ?, 6000, 1, 1)")
      .run(`play-${trackId}-${i}`, trackId, new Date().toISOString(), new Date().toISOString());
  }
}

test('upgrade unit rules: matched, duration mismatch, fingerprint mismatch, metadata mismatch, version graph route', () => {
  const base = {
    durationDeltaMs: 0,
    toleranceMs: 1500,
    fingerprintSimilarity: 0.97,
    targetTitle: 'Track 47',
    sourceTitle: 'Track 47',
    targetArtist: 'Nova Vale',
    sourceArtist: 'Nova Vale',
    targetAlbum: 'First Light',
    sourceAlbum: 'First Light',
    targetVersionType: 'unknown',
    sourceVersionType: 'unknown',
  };
  assert.equal(evaluateMatch(base).reasonCode, 'matched');
  assert.equal(evaluateMatch({ ...base, durationDeltaMs: 4000 }).reasonCode, 'duration_mismatch');
  assert.equal(evaluateMatch({ ...base, fingerprintSimilarity: 0.31 }).reasonCode, 'fingerprint_mismatch');
  assert.equal(evaluateMatch({ ...base, chromaprintMatch: false }).reasonCode, 'fingerprint_mismatch');
  assert.equal(evaluateMatch({ ...base, sourceArtist: 'Other Artist' }).reasonCode, 'metadata_mismatch');
  assert.equal(evaluateMatch({ ...base, sourceTitle: 'Different Song' }).reasonCode, 'metadata_mismatch');
  const remaster = evaluateMatch({ ...base, sourceTitle: 'Track 47 (Remastered 2011)' });
  assert.equal(remaster.reasonCode, 'version_or_remaster_mismatch');
  assert.equal(remaster.relation, 'remaster_of');
  const live = evaluateMatch({ ...base, sourceTitle: 'Track 47 - Live at the Hall', targetVersionType: 'original', sourceVersionType: 'live' });
  assert.equal(live.reasonCode, 'version_or_remaster_mismatch');
  assert.equal(live.relation, 'version_of');
  assert.equal(baseTitle('Track 47 (Remastered 2011)'), 'track 47');
  assert.equal(baseTitle('Track 47 [Live]'), 'track 47');
  assert.deepEqual(versionSignature('Track 47 (Remastered 2011)', null), ['remaster', 'remaster-2011']);
  const same = compareFingerprints({ ok: true, spectral: [1, 2, 3], envelope: [1, 2, 3] }, { ok: true, spectral: [1, 2, 3], envelope: [1, 2, 3] });
  assert.equal(same.similarity, 1);
});

test('upgrade queue ranks plays, liked, suspect and lossy ceiling, and exports wishlist fields for purchase sources', async () => {
  const dataDir = temp('queue');
  const store = new GalaxyStore(dataDir);
  try {
    assert.equal(store.schemaVersion(), SCHEMA_VERSION);
    const mk = (title, label, opts = {}) => {
      const file = path.join(dataDir, `${title.replace(/\s+/g, '-')}.mp3`);
      fs.writeFileSync(file, 'placeholder');
      const id = insertTrackWithFile(store, { title, artist: opts.artist || 'Nova Vale', file, format: 'mp3', liked: Boolean(opts.liked), isrc: opts.isrc || null, mb: opts.mb || null });
      addQuality(store, id, label, { sourceCeiling: label === 'lossy_source_ceiling' ? 'lossy_source' : 'unknown' });
      if (opts.plays) addPlays(store, id, opts.plays);
      return id;
    };
    const verified = mk('Verified One', 'verified_lossless');
    const busy = mk('Busy Suspect', 'suspect_transcode', { plays: 47, liked: true, isrc: 'USABC2600047', mb: 'mbid-47' });
    const ceiling = mk('Ceiling Song', 'lossy_source_ceiling', { plays: 2 });
    const unknown = mk('Pending Song', 'unknown');
    store.createPlaylist('Night').id;
    const playlist = store.getPlaylist(1);
    store.addTrackToPlaylist(playlist.id, busy);

    const queue = computeUpgradeQueue(store);
    assert.equal(queue.candidates.length, 3, 'Verified Lossless is not a candidate');
    assert.ok(!queue.candidates.some((candidate) => candidate.trackId === verified));
    const first = queue.candidates[0];
    assert.equal(first.trackId, busy, '47 plays, liked and suspect ranks first');
    assert.equal(first.plays, 47);
    assert.equal(first.liked, true);
    assert.ok(first.reasons.includes('Played 47 times'));
    assert.ok(first.reasons.includes('Liked'));
    assert.ok(first.reasons.some((reason) => /Suspect Transcode/.test(reason)));
    assert.equal(first.isrc, 'USABC2600047');
    assert.equal(first.musicbrainzRecordingId, 'mbid-47');
    const ceilingEntry = queue.candidates.find((candidate) => candidate.trackId === ceiling);
    assert.ok(ceilingEntry.reasons.some((reason) => /Lossy source ceiling \(permanent\)/.test(reason)));
    const unknownEntry = queue.candidates.find((candidate) => candidate.trackId === unknown);
    assert.ok(unknownEntry.reasons.some((reason) => /Unknown: analysis is pending/.test(reason)));

    assert.deepEqual(queue.wishlist.purchaseFrom, ['Bandcamp', 'Qobuz', 'CD', 'Artist purchase']);
    const wishRow = queue.wishlist.rows.find((row) => row.title === 'Busy Suspect');
    assert.equal(wishRow.isrc, 'USABC2600047');
    assert.equal(wishRow.musicbrainzRecordingId, 'mbid-47');
    const csv = wishlistCsv(queue);
    const lines = csv.trim().split(/\r?\n/);
    assert.equal(lines[0], 'title,artist,isrc,musicbrainz_recording_id,quality_label,plays,liked,purchase_from,reasons');
    assert.ok(lines.some((line) => line.startsWith('Busy Suspect,Nova Vale,USABC2600047,mbid-47,Suspect Transcode,47,yes,')));
    assert.ok(lines[0].includes('isrc') && lines[0].includes('musicbrainz_recording_id'));
  } finally {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('storage budget reports size by label, fixed FLAC and MP3 320 projections, queue projection, and warns without blocking', async () => {
  const dataDir = temp('budget');
  const store = new GalaxyStore(dataDir);
  try {
    const mk = (title, label, bytes) => {
      const file = path.join(dataDir, `${title.replace(/\s+/g, '-')}.mp3`);
      fs.writeFileSync(file, 'placeholder');
      const id = insertTrackWithFile(store, { title, file, format: 'mp3', durationMs: 240000 });
      store.db.prepare('UPDATE tracks SET size_bytes = ? WHERE id = ?').run(bytes, id);
      addQuality(store, id, label);
    };
    mk('Lossy Big', 'lossy_source_ceiling', 5 * 1024 ** 2);
    mk('Verified Small', 'verified_lossless', 30 * 1024 ** 2);
    const budget = computeStorageBudget(store);
    const lossyEntry = budget.byLabel.find((entry) => entry.label === 'lossy_source_ceiling');
    const verifiedEntry = budget.byLabel.find((entry) => entry.label === 'verified_lossless');
    assert.equal(lossyEntry.tracks, 1);
    assert.equal(lossyEntry.bytes, 5 * 1024 ** 2);
    assert.equal(verifiedEntry.bytes, 30 * 1024 ** 2);
    assert.equal(budget.gb, 0.034);
    assert.equal(budget.projections.flac1000.gbMin, 20);
    assert.equal(budget.projections.flac1000.gbMax, 28);
    assert.equal(budget.projections.mp3_320_1000.gb, 9.6);
    assert.equal(budget.projections.flac1000.minutesPerTrack, 4);
    assert.equal(budget.projections.queue.candidates, 1, 'only the lossy ceiling track is in the queue');
    assert.ok(budget.projections.queue.flacGbMin > 0);
    assert.ok(budget.projections.queue.flacGbMax >= budget.projections.queue.flacGbMin);
    assert.equal(budget.budgetGb, 0);
    assert.equal(budget.budgetExceeded, false);

    store.setSetting('storageBudgetGb', '0.001');
    const over = computeStorageBudget(store);
    assert.equal(over.budgetExceeded, true);
    assert.match(over.budgetWarning, /warning only/i, 'budget warning says it only warns');
    assert.match(over.budgetWarning, /Nothing is blocked/i);
    assert.equal(store.getTrack(1).title, 'Lossy Big', 'budget never blocks or changes the library');

    const app = createGalaxyServer({ dataDir: path.join(dataDir, 'api-budget'), port: 0, offline: true, mcpHttpPort: 0 });
    await app.start(0);
    try {
      const api = apiClient(app.url);
      const getBudget = await api.get('/api/storage/budget');
      assert.equal(getBudget.status, 200);
      assert.ok(Array.isArray(getBudget.body.byLabel));
      const patch = await api.patch('/api/settings', { storageBudgetGb: 25.5 });
      assert.equal(patch.status, 200);
      assert.equal(patch.body.storageBudgetGb, 25.5);
      const invalid = await api.patch('/api/settings', { storageBudgetGb: -5 });
      assert.equal(invalid.status, 400);
      const queue = await api.get('/api/upgrade/queue');
      assert.equal(queue.status, 200);
      assert.ok(Array.isArray(queue.body.candidates));
      const csv = await api.get('/api/upgrade/wishlist.csv');
      assert.equal(csv.status, 200);
      assert.match(Buffer.from(csv.body).toString('utf8'), /title,artist,isrc,musicbrainz_recording_id/);
    } finally {
      await app.close();
    }
  } finally {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('acceptance: track 47 with 47 plays, playlists and notes is replaced by a verified FLAC, stats stay, archive holds the old file, and undo restores it', async () => {
  const fixtureDir = temp('acc-files');
  const media = makeAudio(fixtureDir, { name: 'source', title: 'Track 47', artist: 'Nova Vale', album: 'First Light' });
  const dataDir = temp('acc-data');
  const app = createGalaxyServer({ dataDir, port: 0, offline: true, mcpHttpPort: 0 });
  await app.start(0);
  const api = apiClient(app.url);
  const store = app.store;
  try {
    const artistId = store.getOrCreateArtist('Nova Vale');
    const albumId = store.getOrCreateAlbum('First Light', artistId, 2021);
    // Create 46 filler tracks so the target is literally track 47.
    for (let i = 1; i <= 46; i += 1) {
      store.insertTrack({ title: `Filler ${i}`, artistId, albumId, durationMs: 1000, filePath: path.join(dataDir, `filler-${i}.mp3`), fileHash: `filler-${i}`, sourceHash: `filler-src-${i}`, format: 'mp3', albumArtist: 'Nova Vale' });
    }
    const oldFile = managedCopy(store, media.mp3, '47 - Track 47.mp3');
    const trackId = store.insertTrack({
      title: 'Track 47',
      artistId,
      albumId,
      albumArtist: 'Nova Vale',
      trackNumber: 1,
      year: 2021,
      durationMs: 6000,
      filePath: oldFile,
      fileHash: 'track-47-old-hash',
      sourceHash: 'track-47-old-source',
      format: 'mp3',
      bitrate: 128000,
      sampleRate: 44100,
      sizeBytes: fs.statSync(oldFile).size,
      sourceType: 'local',
      originalName: 'Track 47.mp3',
    });
    assert.equal(trackId, 47, 'target track id is 47');
    store.db.prepare("UPDATE tracks SET recording_id = 'recording-47', liked = 1, genre = 'Ambient', ai_notes = 'User note for track 47', lyrics_plain = 'line one' WHERE id = 47").run();
    store.db.prepare("INSERT INTO metadata_provenance (track_id, field, value_json, source_type, source_name, evidence_tier, confidence, quote, applied, created_at) VALUES (47, 'title', '\"Track 47\"', 'user_edit', 'User edit', 'user', 100, 'Manual title', 1, ?)").run(new Date().toISOString());
    addPlays(store, trackId, 47);
    const playlist = store.createPlaylist('Night Drive');
    store.addTrackToPlaylist(playlist.id, trackId);
    const oldQuality = await analyzeTrackQuality(store, trackId, { dataDir });
    assert.equal(oldQuality.qualityLabel, 'lossy_source_ceiling', 'source track starts lossy');
    const oldHash = await sha256File(oldFile);
    const statsBefore = store.getStats();
    const playsBefore = statsBefore.topTracks.find((entry) => entry.trackId === 47).plays;
    assert.equal(playsBefore, 47);
    const identityBefore = { ...store.db.prepare('SELECT recording_id, liked, genre, ai_notes, lyrics_plain FROM tracks WHERE id = 47').get() };

    // User supplies a better file through the existing import.
    const started = await api.post('/api/imports', { sourceType: 'local', total: 1 });
    assert.equal(started.status, 201);
    const upload = await api.upload(`/api/imports/${started.body.id}/files?name=${encodeURIComponent('Track 47.flac')}`, fs.readFileSync(media.flac));
    assert.equal(upload.status, 200);
    assert.equal(upload.body.status, 'imported');
    await api.post(`/api/imports/${started.body.id}/finish`, {});
    const sourceId = upload.body.track.id;
    const importedSource = store.getTrackFile(sourceId);
    assert.ok(fs.existsSync(importedSource.file_path), 'imported FLAC is managed by Galaxy');
    assert.equal(importedSource.format, 'flac');

    // Preflight match check uses fingerprint, duration and metadata.
    const check = await api.post('/api/tracks/47/quality/replace/check', { sourceTrackId: sourceId, acquisitionOrigin: 'cd_rip', acquisitionSource: 'CD rip' });
    assert.equal(check.status, 200);
    assert.equal(check.body.ok, true, `match should pass: ${check.body.reason}`);
    assert.equal(check.body.reasonCode, 'matched');
    assert.ok(check.body.fingerprint.similarity >= 0.8, `fingerprint similarity: ${check.body.fingerprint.similarity}`);
    assert.equal(check.body.durationDeltaMs, 0);
    assert.equal(check.body.sourceQuality.qualityLabel, 'verified_lossless');

    // User confirms the replace.
    const replaced = await api.post('/api/tracks/47/quality/replace', { sourceTrackId: sourceId, acquisitionOrigin: 'cd_rip', acquisitionSource: 'CD rip' });
    assert.equal(replaced.status, 200, JSON.stringify({ body: replaced.body, audit: store.db.prepare('SELECT action, detail FROM quality_audit WHERE track_id = 47 ORDER BY id').all() }));
    assert.equal(replaced.body.ok, true);
    assert.equal(replaced.body.quality.qualityLabel, 'verified_lossless', 'label becomes Verified Lossless');
    assert.equal(replaced.body.track.id, 47, 'same track row and recording identity');
    const activeAfter = store.getTrackFile(47);
    assert.ok(activeAfter.file_path.endsWith('.flac'));
    assert.ok(fs.existsSync(activeAfter.file_path));
    assert.equal(fs.existsSync(oldFile), false, 'old active file left the library folder');
    const archivePath = replaced.body.replacement.archivePath;
    assert.ok(fs.existsSync(archivePath), 'old file is in the archive folder');
    assert.equal(await sha256File(archivePath), oldHash, 'archived file checksum matches the old file');
    assert.equal(await sha256File(store.getTrackFile(47).file_path), await sha256File(media.flac), 'new active file matches supplied FLAC');
    assert.equal(store.getTrack(sourceId), null, 'imported source duplicate is consumed after the swap');

    // Stats, likes, playlists, notes, metadata, provenance and user edits stay.
    const statsAfter = store.getStats();
    assert.equal(statsAfter.topTracks.find((entry) => entry.trackId === 47).plays, 47, '47 plays stay on track 47');
    assert.equal(statsAfter.totalPlays, statsBefore.totalPlays, 'total play count unchanged');
    const identityAfter = { ...store.db.prepare('SELECT recording_id, liked, genre, ai_notes, lyrics_plain FROM tracks WHERE id = 47').get() };
    assert.deepEqual(identityAfter, identityBefore, 'recording identity, liked, notes and genre unchanged');
    assert.deepEqual(store.getPlaylist(playlist.id).trackIds, [47], 'playlist membership unchanged');
    const provenanceCount = Number(store.db.prepare("SELECT COUNT(*) AS n FROM metadata_provenance WHERE track_id = 47 AND source_type = 'user_edit'").get().n);
    assert.equal(provenanceCount, 1, 'user provenance row preserved');
    const auditAfter = store.db.prepare('SELECT action, actor, created_at FROM quality_audit WHERE track_id = 47 ORDER BY id').all();
    assert.ok(auditAfter.some((row) => row.action === 'replace_completed' && row.actor === 'local_user' && row.created_at));
    assert.ok(auditAfter.some((row) => row.action === 'replace' && row.actor === 'local_user' && row.created_at));
    const history = await api.get('/api/tracks/47/quality/replacements');
    assert.equal(history.status, 200);
    assert.equal(history.body.replacements[0].canUndo, true);
    assert.ok(history.body.replacements[0].archivePath.includes('Archive'));

    // Undo restores the old asset and its label, with stats still intact.
    const undone = await api.post('/api/tracks/47/quality/replace/undo', {});
    assert.equal(undone.status, 200, JSON.stringify(undone.body));
    assert.equal(undone.body.ok, true);
    assert.equal(undone.body.quality.qualityLabel, 'lossy_source_ceiling', 'undo restores the previous label');
    assert.equal(store.getTrackFile(47).file_path, oldFile, 'undo restores the previous file path');
    assert.equal(store.getTrackFile(47).format, 'mp3');
    assert.ok(fs.existsSync(oldFile));
    assert.equal(await sha256File(oldFile), oldHash);
    assert.ok(fs.existsSync(archivePath), 'archived old file remains archived as a record');
    assert.equal(store.getStats().topTracks.find((entry) => entry.trackId === 47).plays, 47, 'plays stay after undo');
    assert.equal(Number(store.db.prepare('SELECT liked FROM tracks WHERE id = 47').get().liked), 1);
    assert.deepEqual(store.getPlaylist(playlist.id).trackIds, [47]);
    assert.equal(store.db.prepare('SELECT ai_notes FROM tracks WHERE id = 47').get().ai_notes, 'User note for track 47');
    const auditRows = store.db.prepare('SELECT action, actor, created_at FROM quality_audit WHERE track_id = 47 ORDER BY id').all();
    assert.ok(auditRows.some((row) => row.action === 'undo' && row.actor === 'local_user' && row.created_at));
    assert.equal((await api.get('/api/tracks/47/quality/replacements')).body.replacements[0].canUndo, false);
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  }
});

test('mismatch blocks: duration, fingerprint, metadata, remaster routes to version graph, and a source with listening history is refused', async () => {
  const fixtureDir = temp('mismatch-files');
  const same = makeAudio(fixtureDir, { name: 'same', title: 'Track 47', artist: 'Nova Vale', album: 'First Light' });
  const different = makeAudio(fixtureDir, { name: 'different', duration: 6, tone: 1400, noise: false, title: 'Track 47', artist: 'Nova Vale', album: 'First Light' });
  const short = makeAudio(fixtureDir, { name: 'short', duration: 3, tone: 440, title: 'Track 47', artist: 'Nova Vale', album: 'First Light' });
  const remasterFlac = retag(fixtureDir, same.flac, 'remaster.flac', { title: 'Track 47 (Remastered 2011)', artist: 'Nova Vale' });
  const otherArtistFlac = retag(fixtureDir, same.flac, 'other.flac', { title: 'Track 47', artist: 'Other Artist' });
  const dataDir = temp('mismatch-data');
  const store = new GalaxyStore(dataDir);
  try {
    const targetFile = managedCopy(store, same.mp3, 'Target.mp3');
    const targetId = insertTrackWithFile(store, { title: 'Track 47', artist: 'Nova Vale', album: 'First Light', file: targetFile, format: 'mp3' });
    addQuality(store, targetId, 'lossy_high');
    const oldHash = await sha256File(targetFile);
    const insertSource = (title, artist, file, opts = {}) => {
      const copied = managedCopy(store, file, `${title.replace(/[^a-z0-9]+/gi, '-')}-${Math.random().toString(16).slice(2)}.flac`);
      const id = insertTrackWithFile(store, { title, artist, album: 'First Light', file: copied, format: 'flac', ...opts });
      return id;
    };
    const shortSource = insertSource('Track 47', 'Nova Vale', short.flac, { durationMs: 3000 });
    const shortCheck = await checkUpgradeMatch(store, targetId, { sourceTrackId: shortSource, acquisitionOrigin: 'cd_rip' });
    assert.equal(shortCheck.blocked, true);
    assert.equal(shortCheck.reasonCode, 'duration_mismatch');

    const diffSource = insertSource('Track 47', 'Nova Vale', different.flac);
    const diffCheck = await checkUpgradeMatch(store, targetId, { sourceTrackId: diffSource, acquisitionOrigin: 'cd_rip' });
    assert.equal(diffCheck.blocked, true);
    assert.equal(diffCheck.reasonCode, 'fingerprint_mismatch', `similarity=${diffCheck.fingerprint?.similarity} ${diffCheck.reason}`);

    const artistSource = insertSource('Track 47', 'Other Artist', otherArtistFlac);
    const artistCheck = await checkUpgradeMatch(store, targetId, { sourceTrackId: artistSource, acquisitionOrigin: 'cd_rip' });
    assert.equal(artistCheck.blocked, true);
    assert.equal(artistCheck.reasonCode, 'metadata_mismatch');

    const remasterSource = insertSource('Track 47 (Remastered 2011)', 'Nova Vale', remasterFlac);
    const versionCheck = await checkUpgradeMatch(store, targetId, { sourceTrackId: remasterSource, acquisitionOrigin: 'cd_rip' });
    assert.equal(versionCheck.blocked, true);
    assert.equal(versionCheck.reasonCode, 'version_or_remaster_mismatch');
    assert.equal(versionCheck.versionLinked, true);
    const versionLinks = store.getMetadataExtra(targetId).versions;
    assert.equal(versionLinks.length, 1, 'blocked remaster is routed to the version graph');
    assert.equal(versionLinks[0].relatedTrackId, remasterSource);
    assert.equal(versionLinks[0].relation, 'remaster_of');
    assert.equal(store.getTrackFile(targetId).file_hash, store.getTrackFile(targetId).file_hash);
    assert.equal(await sha256File(targetFile), oldHash, 'blocked attempts leave the original file untouched');

    // A source track that already has plays is refused so no history is lost.
    const usedSource = insertSource('Track 47', 'Nova Vale', same.flac);
    addPlays(store, usedSource, 1);
    const usedCheck = await checkUpgradeMatch(store, targetId, { sourceTrackId: usedSource, acquisitionOrigin: 'cd_rip' });
    assert.equal(usedCheck.blocked, true);
    assert.equal(usedCheck.reasonCode, 'source_in_use');
  } finally {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  }
});

test('mid-way failure keeps the original file in place and the track working for every failure stage', async () => {
  const fixtureDir = temp('fail-files');
  const media = makeAudio(fixtureDir, { name: 'source', title: 'Track 47', artist: 'Nova Vale', album: 'First Light' });
  const dataDir = temp('fail-data');
  const store = new GalaxyStore(dataDir);
  try {
    const oldFile = managedCopy(store, media.mp3, 'Track 47.mp3');
    const targetId = insertTrackWithFile(store, { title: 'Track 47', artist: 'Nova Vale', album: 'First Light', file: oldFile, format: 'mp3' });
    addPlays(store, targetId, 5);
    const oldQuality = await analyzeTrackQuality(store, targetId, { dataDir });
    assert.equal(oldQuality.qualityLabel, 'lossy_source_ceiling');
    const oldHash = await sha256File(oldFile);
    const before = store.getTrack(targetId);
    const newHash = await sha256File(media.flac);

    for (const failAt of ['stage_copy', 'stage_checksum', 'archive_copy', 'new_copy', 'swap', 'swap_after_insert', 'analyze', 'after_swap']) {
      const sourceFile = managedCopy(store, media.flac, `Source-${failAt}.flac`);
      const sourceId = store.insertTrack({
        title: 'Track 47',
        artistId: store.getTrack(targetId).artistId,
        albumId: store.getTrack(targetId).albumId,
        albumArtist: 'Nova Vale',
        durationMs: 6000,
        filePath: sourceFile,
        fileHash: `source-hash-${failAt}`,
        sourceHash: `source-src-${failAt}`,
        format: 'flac',
        sourceType: 'local',
        originalName: 'Track 47.flac',
      });
      await assert.rejects(
        () => replaceTrackAsset(store, targetId, { sourceTrackId: sourceId, acquisitionOrigin: 'cd_rip', acquisitionSource: 'CD rip', failAt }),
        (error) => error.code === 'replace_failed' && /original file is still in place/i.test(error.message),
        `failAt=${failAt} must fail safely`,
      );
      const track = store.getTrackFile(targetId);
      assert.equal(store.getTrack(targetId).title, 'Track 47');
      assert.equal(track.file_path, oldFile, `failAt=${failAt}: pointer stays old`);
      assert.equal(track.format, 'mp3', `failAt=${failAt}: format stays mp3`);
      assert.equal(store.getTrackFile(targetId).file_path, oldFile);
      assert.equal(await sha256File(oldFile), oldHash, `failAt=${failAt}: original file still in place with same checksum`);
      const quality = store.getMetadataExtra(targetId).quality;
      assert.equal(quality.qualityLabel, 'lossy_source_ceiling', `failAt=${failAt}: quality label restored`);
      assert.equal(store.getMetadataExtra(targetId).identity.recordingId, null);
      assert.equal(Number(store.db.prepare("SELECT COUNT(*) AS n FROM plays WHERE track_id = ? AND counted = 1").get(targetId).n), 5, `failAt=${failAt}: plays intact`);
      assert.ok(store.getTrack(sourceId), `failAt=${failAt}: source track still present`);
      const failedAudit = store.db.prepare("SELECT COUNT(*) AS n FROM quality_audit WHERE track_id = ? AND action = 'replace_failed'").get(targetId).n;
      assert.ok(Number(failedAudit) >= 1, `failAt=${failAt}: failure is audited`);
      // The old active path must still hold a readable file (mp3 hash unchanged) and the DB points at it.
      assert.ok(fs.existsSync(store.getTrackFile(targetId).file_path));
      store.deleteTrack(sourceId);
    }

    // After all failures, a clean replace still works and undo restores it.
    const finalSourceFile = managedCopy(store, media.flac, 'Source-final.flac');
    const finalSourceId = store.insertTrack({
      title: 'Track 47',
      artistId: store.getTrack(targetId).artistId,
      albumId: store.getTrack(targetId).albumId,
      albumArtist: 'Nova Vale',
      durationMs: 6000,
      filePath: finalSourceFile,
      fileHash: 'source-hash-final',
      sourceHash: 'source-src-final',
      format: 'flac',
      sourceType: 'local',
      originalName: 'Track 47.flac',
    });
    const replaced = await replaceTrackAsset(store, targetId, { sourceTrackId: finalSourceId, acquisitionOrigin: 'cd_rip', acquisitionSource: 'CD rip' });
    assert.equal(replaced.ok, true, replaced.reason || 'clean replace after failures');
    assert.equal(replaced.quality.qualityLabel, 'verified_lossless');
    assert.equal(await sha256File(store.getTrackFile(targetId).file_path), newHash);
    const undone = await undoReplacement(store, targetId, {});
    assert.equal(undone.ok, true);
    assert.equal(undone.quality.qualityLabel, 'lossy_source_ceiling');
    assert.equal(store.getTrackFile(targetId).file_path, oldFile);
    assert.equal(await sha256File(oldFile), oldHash);
    assert.equal(store.getTrack(targetId).id, before.id);
  } finally {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  }
});
