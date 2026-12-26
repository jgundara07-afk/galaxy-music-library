import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { GalaxyStore, SCHEMA_VERSION } from '../server/db.mjs';
import { createGalaxyServer } from '../server/index.mjs';
import { apiClient, importFixtureSet, tempDir } from './helpers.mjs';
import { resolveTool } from '../server/tools.mjs';
import {
  deriveAcquisitionOrigin,
  deriveQuality,
  deriveSourceCeiling,
  classifySpectral,
  isLossyHigh,
  LABEL_TEXT,
  QUALITY_LABELS,
  saveQuality,
  analyzeTrackQuality,
} from '../server/quality.mjs';

const FLAC_FACTS = { codec: 'flac', container: 'flac', bitDepth: 16, sampleRate: 44100, bitrate: 900000, encoder: null };
const CONSISTENT_SPECTRUM = { cutoffHz: 21900, shelfDbPerKhz: 0, hfFloorDb: -13.2, rmsDb: -22.3, hfHoleCount: 0, hfHoleRatio: 0 };
const TRANSCODE_SPECTRUM = { cutoffHz: 16758, shelfDbPerKhz: 95.2, hfFloorDb: -73.5, rmsDb: -22.7, hfHoleCount: 0, hfHoleRatio: 0 };
const DARK_SPECTRUM = { cutoffHz: 17540, shelfDbPerKhz: 4.5, hfFloorDb: -59.6, rmsDb: -22.4, hfHoleCount: 0, hfHoleRatio: 0 };
const QUIET_SPECTRUM = { cutoffHz: 21900, shelfDbPerKhz: 0, hfFloorDb: -20, rmsDb: -48.3, hfHoleCount: 0, hfHoleRatio: 0 };

function makeFlac(dir, name = 'noise') {
  const ffmpeg = resolveTool('ffmpeg');
  if (!fs.existsSync(ffmpeg)) return null;
  const out = path.join(dir, `${name}.flac`);
  const result = spawnSync(
    ffmpeg,
    ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'anoisesrc=color=pink:amplitude=0.3:duration=2:sample_rate=44100', '-ac', '2', '-c:a', 'flac', out],
    { encoding: 'utf8', timeout: 30000 },
  );
  return result.status === 0 && fs.existsSync(out) ? out : null;
}

test('quality labels are exactly the six section 6.2 labels and never a verdict word', () => {
  assert.deepEqual(QUALITY_LABELS, ['verified_lossless', 'lossless_container_unverified', 'suspect_transcode', 'lossy_high', 'lossy_source_ceiling', 'unknown']);
  assert.deepEqual(LABEL_TEXT, {
    verified_lossless: 'Verified Lossless',
    lossless_container_unverified: 'Lossless Container Unverified',
    suspect_transcode: 'Suspect Transcode',
    lossy_high: 'Lossy High',
    lossy_source_ceiling: 'Lossy Source Ceiling',
    unknown: 'Unknown',
  });
  for (const text of Object.values(LABEL_TEXT)) {
    assert.doesNotMatch(text, /fake/i, 'no label uses a fake verdict');
  }
});

test('verified lossless needs lossless codec, consistent spectrum and a credible lossless origin', () => {
  const verified = deriveQuality({ facts: FLAC_FACTS, spectrum: CONSISTENT_SPECTRUM, origin: 'cd_rip', options: { acquisitionSource: 'CD rip' } });
  assert.equal(verified.qualityLabel, 'verified_lossless');
  assert.equal(verified.sourceCeiling, 'lossless_source');
  assert.equal(verified.spectralConfidence, 'consistent');
  assert.match(verified.evidence, /consistent/i);
  assert.doesNotMatch(verified.evidence, /fake/i);

  const unknownOrigin = deriveQuality({ facts: FLAC_FACTS, spectrum: CONSISTENT_SPECTRUM, origin: 'unknown' });
  assert.equal(unknownOrigin.qualityLabel, 'lossless_container_unverified');
  assert.equal(unknownOrigin.sourceCeiling, 'unknown');
  assert.match(unknownOrigin.evidence, /not enough for Verified Lossless|origin is not a verified/i);
});

test('suspect transcode is evidence wording for a likely lossy ancestor, not a verdict', () => {
  const quality = deriveQuality({ facts: FLAC_FACTS, spectrum: TRANSCODE_SPECTRUM, origin: 'unknown' });
  assert.equal(quality.qualityLabel, 'suspect_transcode');
  assert.equal(quality.spectralConfidence, 'likely_transcode');
  assert.match(quality.evidence, /evidence/i);
  assert.match(quality.evidence, /not a verdict/i);
  assert.doesNotMatch(quality.evidence, /fake/i);
  assert.ok(quality.transformations.includes('likely_lossy_ancestor'));
  // A credible origin does not hide spectral evidence of a lossy ancestor.
  const claimedCdRip = deriveQuality({ facts: FLAC_FACTS, spectrum: TRANSCODE_SPECTRUM, origin: 'cd_rip' });
  assert.equal(claimedCdRip.qualityLabel, 'suspect_transcode');
});

test('inconclusive is first class for dark, filtered and quiet audio and never auto-labels suspect', () => {
  const dark = classifySpectral(DARK_SPECTRUM, FLAC_FACTS);
  assert.equal(dark.confidence, 'inconclusive');
  assert.equal(dark.reasonCode, 'gentle_rolloff');
  assert.match(dark.reason, /dark, filtered, vinyl or vintage/i);
  const darkQuality = deriveQuality({ facts: FLAC_FACTS, spectrum: DARK_SPECTRUM, origin: 'cd_rip' });
  assert.equal(darkQuality.qualityLabel, 'lossless_container_unverified');
  assert.equal(darkQuality.spectralConfidence, 'inconclusive');

  const quiet = classifySpectral(QUIET_SPECTRUM, FLAC_FACTS);
  assert.equal(quiet.confidence, 'inconclusive');
  assert.equal(quiet.reasonCode, 'quiet_signal');
  const quietQuality = deriveQuality({ facts: FLAC_FACTS, spectrum: QUIET_SPECTRUM, origin: 'cd_rip' });
  assert.equal(quietQuality.qualityLabel, 'lossless_container_unverified');
  assert.equal(quietQuality.spectralConfidence, 'inconclusive');
});

test('lossy native files get Lossy High only at the documented high bitrate tiers, otherwise Lossy Source Ceiling', () => {
  const mp3High = deriveQuality({ facts: { codec: 'mp3', container: 'mp3', sampleRate: 44100, bitrate: 320000, bitDepth: null }, spectrum: null, origin: 'unknown' });
  assert.equal(mp3High.qualityLabel, 'lossy_high');
  assert.equal(mp3High.sourceCeiling, 'lossy_source');
  assert.match(mp3High.evidence, /Lossless audio cannot be restored/i);

  const mp3Mid = deriveQuality({ facts: { codec: 'mp3', container: 'mp3', sampleRate: 44100, bitrate: 192000, bitDepth: null }, spectrum: null, origin: 'unknown' });
  assert.equal(mp3Mid.qualityLabel, 'lossy_source_ceiling');
  assert.ok(isLossyHigh('mp3', 320000));
  assert.ok(!isLossyHigh('mp3', 256000 - 1));
  assert.ok(isLossyHigh('mp3', 256000));
  assert.ok(isLossyHigh('aac', 256000));
  assert.ok(!isLossyHigh('aac', 128000));
  assert.ok(isLossyHigh('opus', 160000));
  assert.ok(!isLossyHigh('opus', 96000));

  const aacHigh = deriveQuality({ facts: { codec: 'aac', container: 'm4a', sampleRate: 44100, bitrate: 256000, bitDepth: null }, spectrum: null, origin: 'purchased' });
  assert.equal(aacHigh.qualityLabel, 'lossy_high');
  const opusHigh = deriveQuality({ facts: { codec: 'opus', container: 'opus', sampleRate: 48000, bitrate: 160000, bitDepth: null }, spectrum: null, origin: 'unknown' });
  assert.equal(opusHigh.qualityLabel, 'lossy_high');
});

test('source ceiling is permanent: YouTube or a known lossy source stays Lossy Source Ceiling even in a lossless container', () => {
  const track = { sourceType: 'youtube', sourceUrl: 'https://www.youtube.com/watch?v=abc123', format: 'flac', originalName: 'song.webm' };
  const origin = deriveAcquisitionOrigin(track);
  assert.equal(origin, 'youtube');
  const ceiling = deriveSourceCeiling(FLAC_FACTS, origin);
  assert.equal(ceiling, 'lossy_source');
  const quality = deriveQuality({ facts: FLAC_FACTS, spectrum: CONSISTENT_SPECTRUM, track, origin });
  assert.equal(quality.qualityLabel, 'lossy_source_ceiling');
  assert.equal(quality.sourceCeiling, 'lossy_source');
  assert.ok(quality.transformations.includes('youtube_lossy_source'));
  assert.match(quality.evidence, /permanent/i);
  assert.match(quality.evidence, /no FLAC upgrade is claimed/i);

  // Re-analysis cannot upgrade a permanent ceiling, even if a later origin hint looks credible.
  const again = deriveQuality({ facts: FLAC_FACTS, spectrum: CONSISTENT_SPECTRUM, track: { sourceType: 'local' }, origin: 'bandcamp', options: { sourceCeiling: 'lossy_source' } });
  assert.equal(again.qualityLabel, 'lossy_source_ceiling');
  assert.equal(again.sourceCeiling, 'lossy_source');

  // A lossy YouTube file is also Lossy Source Ceiling, never Lossy High, even at high bitrate.
  const ytOpus = deriveQuality({ facts: { codec: 'opus', container: 'opus', sampleRate: 48000, bitrate: 160000, bitDepth: null }, spectrum: null, track, origin: 'youtube' });
  assert.equal(ytOpus.qualityLabel, 'lossy_source_ceiling');
});

test('missing ffprobe or ffmpeg keeps the label Unknown and says why', () => {
  const noProbe = deriveQuality({ facts: null, spectrum: null, origin: 'cd_rip', missingTool: 'ffprobe' });
  assert.equal(noProbe.qualityLabel, 'unknown');
  assert.match(noProbe.qualityNotes, /ffprobe is missing/i);
  assert.doesNotMatch(noProbe.evidence, /verified|suspect/i);

  const noFfmpeg = deriveQuality({ facts: FLAC_FACTS, spectrum: null, origin: 'cd_rip', missingTool: 'ffmpeg' });
  assert.equal(noFfmpeg.qualityLabel, 'unknown');
  assert.match(noFfmpeg.qualityNotes, /ffmpeg is missing/i);
  assert.match(noFfmpeg.qualityNotes, /stays Unknown rather than guessing/i);

  const noProbeLossy = deriveQuality({ facts: null, spectrum: null, origin: 'unknown', missingTool: 'ffprobe' });
  assert.equal(noProbeLossy.qualityLabel, 'unknown');
});

test('track_quality schema keeps recording identity separate from the replaceable file asset', () => {
  const dataDir = tempDir('galaxy-quality-schema-');
  const store = new GalaxyStore(dataDir);
  try {
    assert.equal(store.schemaVersion(), SCHEMA_VERSION);
    const qualityColumns = store.db.prepare('PRAGMA table_info(track_quality)').all().map((row) => row.name);
    for (const column of ['track_id', 'codec', 'container', 'bit_depth', 'sample_rate', 'bitrate', 'encoder', 'source_ceiling', 'acquisition_source', 'transformations_json', 'quality_label', 'spectral_cutoff_hz', 'spectral_shelf_db_per_khz', 'spectral_confidence', 'spectrogram_file', 'analyzed_at', 'quality_notes']) {
      assert.ok(qualityColumns.includes(column), `track_quality has ${column}`);
    }
    const trackColumns = store.db.prepare('PRAGMA table_info(tracks)').all().map((row) => row.name);
    for (const column of ['recording_id', 'musicbrainz_recording_id', 'file_hash', 'file_path', 'format', 'bitrate', 'sample_rate']) {
      assert.ok(trackColumns.includes(column), `tracks has ${column}`);
    }
    // Quality facts live in track_quality, so a future file swap does not change recording identity columns.
    assert.ok(!qualityColumns.includes('recording_id'), 'recording identity is not stored in track_quality');
    assert.ok(!qualityColumns.includes('file_hash'), 'file asset hash is not stored in track_quality');
  } finally {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('real analysis writes a quality row and provenance, labels lossless, YouTube ceiling and missing tools', async () => {
  const dataDir = tempDir('galaxy-quality-run-');
  const store = new GalaxyStore(dataDir);
  const savedFfmpeg = process.env.GALAXY_FFMPEG;
  try {
    const flacPath = makeFlac(dataDir, 'noise');
    if (!flacPath) {
      console.log('ffmpeg not available: live quality analysis assertions skipped');
      return;
    }
    const artistId = store.getOrCreateArtist('Quality Fixture');
    const insert = (file, extra = {}) =>
      store.insertTrack({
        title: extra.title || 'Noise',
        artistId,
        albumId: null,
        year: null,
        durationMs: 2000,
        filePath: file,
        fileHash: `quality-hash-${extra.title || 'one'}`,
        sourceHash: `quality-src-${extra.title || 'one'}`,
        format: 'flac',
        originalName: 'noise.flac',
        sourceType: extra.sourceType || 'local',
        sourceUrl: extra.sourceUrl || null,
        albumArtist: 'Quality Fixture',
      });
    const verifiedId = insert(flacPath, { title: 'Bandcamp FLAC' });
    const before = { ...store.db.prepare('SELECT file_hash, recording_id, musicbrainz_recording_id FROM tracks WHERE id = ?').get(verifiedId) };
    const verified = await analyzeTrackQuality(store, verifiedId, { dataDir, acquisitionOrigin: 'bandcamp', acquisitionSource: 'Bandcamp purchase' });
    assert.equal(verified.qualityLabel, 'verified_lossless');
    assert.equal(verified.sourceCeiling, 'lossless_source');
    assert.equal(verified.spectralConfidence, 'consistent');
    assert.ok(verified.spectralCutoffHz >= 20000, 'full-band spectrum cutoff');
    assert.ok(verified.spectrogramFile, 'spectrogram thumbnail file recorded');
    assert.ok(fs.existsSync(path.join(dataDir, 'Spectrograms', verified.spectrogramFile)), 'spectrogram file exists');
    const after = { ...store.db.prepare('SELECT file_hash, recording_id, musicbrainz_recording_id FROM tracks WHERE id = ?').get(verifiedId) };
    assert.deepEqual(after, before, 'analysis never changes file hash or recording identity');
    const prov = store.db.prepare("SELECT source_type, applied, quote FROM metadata_provenance WHERE track_id = ? AND field = 'quality_label' ORDER BY id DESC LIMIT 1").get(verifiedId);
    assert.equal(prov.source_type, 'audio_analysis');
    assert.equal(Boolean(prov.applied), true);
    assert.match(prov.quote, /Lossless FLAC container/i);

    const ytFlac = makeFlac(dataDir, 'noise-yt') || flacPath;
    const ytId = insert(ytFlac, { title: 'YouTube FLAC', sourceType: 'youtube', sourceUrl: 'https://www.youtube.com/watch?v=demo' });
    const yt = await analyzeTrackQuality(store, ytId, { dataDir });
    assert.equal(yt.qualityLabel, 'lossy_source_ceiling');
    assert.equal(yt.sourceCeiling, 'lossy_source');
    assert.match(yt.qualityNotes, /permanent/i);

    // Missing ffmpeg: the track stays Unknown and says why.
    const missingFlac = makeFlac(dataDir, 'noise-missing') || flacPath;
    process.env.GALAXY_FFMPEG = path.join(dataDir, 'missing', 'ffmpeg');
    const missingId = insert(missingFlac, { title: 'Missing ffmpeg' });
    const missing = await analyzeTrackQuality(store, missingId, { dataDir, acquisitionOrigin: 'bandcamp' });
    assert.equal(missing.qualityLabel, 'unknown');
    assert.match(missing.qualityNotes, /ffmpeg is not available|ffmpeg is missing/i);
    if (savedFfmpeg === undefined) delete process.env.GALAXY_FFMPEG;
    else process.env.GALAXY_FFMPEG = savedFfmpeg;
  } finally {
    if (savedFfmpeg === undefined) delete process.env.GALAXY_FFMPEG;
    else process.env.GALAXY_FFMPEG = savedFfmpeg;
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('API quality analyze returns label facts and serves the spectrogram thumbnail without changing the file', async () => {
  const dataDir = tempDir('galaxy-quality-api-');
  const app = createGalaxyServer({ dataDir, port: 0, offline: true, mcpHttpPort: 0 });
  await app.start(0);
  const api = apiClient(app.url);
  try {
    await importFixtureSet(app, api);
    const library = (await api.get('/api/library')).body;
    const track = library.tracks.find((entry) => entry.title === 'First Light');
    const rawBefore = { ...app.store.db.prepare('SELECT file_hash, file_path, recording_id FROM tracks WHERE id = ?').get(track.id) };
    const response = await api.post(`/api/tracks/${track.id}/quality/analyze`, {});
    assert.equal(response.status, 200);
    assert.equal(response.body.quality.qualityLabel, 'lossy_source_ceiling');
    assert.equal(response.body.quality.codec, 'mp3');
    assert.equal(response.body.quality.sourceCeiling, 'lossy_source');
    assert.equal(response.body.extra.quality.qualityLabel, 'lossy_source_ceiling');
    assert.equal(response.body.extra.quality.spectralConfidence, 'inconclusive');
    assert.match(response.body.quality.evidence, /Lossy source ceiling|lossy source ceiling/i);
    const rawAfter = { ...app.store.db.prepare('SELECT file_hash, file_path, recording_id FROM tracks WHERE id = ?').get(track.id) };
    assert.deepEqual(rawAfter, rawBefore, 'analysis leaves the audio file and recording identity untouched');
    const rows = app.store.db.prepare('SELECT COUNT(*) AS n FROM track_quality WHERE track_id = ?').get(track.id);
    assert.equal(Number(rows.n), 1);
    const again = await api.post(`/api/tracks/${track.id}/quality/analyze`, {});
    assert.equal(again.status, 200);
    assert.equal(Number(app.store.db.prepare('SELECT COUNT(*) AS n FROM track_quality WHERE track_id = ?').get(track.id).n), 1, 're-analysis updates the same row');
    const labels = await api.get('/api/quality/labels');
    assert.equal(labels.status, 200);
    assert.equal(labels.body.labels.verified_lossless, 'Verified Lossless');
    const libAfter = (await api.get('/api/library')).body;
    assert.equal(libAfter.tracks.find((entry) => entry.id === track.id).qualityLabel, 'lossy_source_ceiling', 'library rows carry the stored quality label for badges and filters');
    const searchAfter = (await api.get('/api/search?q=First')).body;
    assert.equal(searchAfter.tracks.find((entry) => entry.id === track.id).qualityLabel, 'lossy_source_ceiling', 'search result rows carry the stored quality label too');
    // Spectrogram route is only present when a thumbnail exists; fixture MP3 analysis produces one with ffmpeg.
    if (response.body.extra.quality.spectrogramFile) {
      const png = await fetch(`${app.url}/api/tracks/${track.id}/spectrogram`);
      assert.equal(png.status, 200);
      assert.match(png.headers.get('content-type') || '', /image\/png/);
      const bytes = Buffer.from(await png.arrayBuffer());
      assert.ok(bytes.length > 1000, 'spectrogram PNG has content');
    }
  } finally {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
