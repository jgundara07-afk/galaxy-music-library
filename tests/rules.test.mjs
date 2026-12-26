import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeUnicode,
  normalizeKey,
  normalizePersonKey,
  stripProducerTags,
  extractFeatured,
  resolveAlias,
  coalesceAlbumArtist,
  discGroupKey,
  groupTracksByDisc,
  detectVersion,
  detectExplicitCleanPair,
  normalizeDate,
  datePrecision,
  dateYear,
  datesConflict,
  resolveDisplayYear,
  sourceRank,
  resolveField,
  detectDuplicates,
  completenessScore,
  COMPLETENESS_WEIGHTS,
} from '../server/rules.mjs';

test('rule: normalizeUnicode and keys', () => {
  assert.equal(normalizeUnicode('  Beyonc\u00e9\u00a0\u2014  \u201cHalo\u201d '), 'Beyoncé - "Halo"');
  assert.equal(normalizeUnicode('It\u2019s  fine'), "It's fine");
  assert.equal(normalizeKey('  D\u2019Angelo & The Vanguard!! '), 'dangelo and the vanguard');
  assert.equal(normalizePersonKey('Beyonc\u00e9'), 'beyonce');
  assert.equal(normalizeKey('Sigur R\u00f3s'), 'sigur ros');
});

test('rule: stripProducerTags removes bracketed and trailing producer tags', () => {
  const a = stripProducerTags('Midnight Run (Prod. by Nova Sound)');
  assert.equal(a.title, 'Midnight Run');
  assert.deepEqual(a.producers, ['Nova Sound']);
  const b = stripProducerTags('Midnight Run [prod. by Kai & Lune]');
  assert.equal(b.title, 'Midnight Run');
  assert.deepEqual(b.producers, ['Kai', 'Lune']);
  const c = stripProducerTags('Midnight Run prod. by Metro');
  assert.equal(c.title, 'Midnight Run');
  assert.deepEqual(c.producers, ['Metro']);
  const d = stripProducerTags('Plain Title');
  assert.equal(d.title, 'Plain Title');
  assert.deepEqual(d.producers, []);
});

test('rule: extractFeatured pulls featured artists from title and artist', () => {
  const a = extractFeatured('Two of Us (feat. Ada Line)', 'Nova Vale');
  assert.deepEqual(a, { title: 'Two of Us', artist: 'Nova Vale', featured: ['Ada Line'] });
  const b = extractFeatured('Night Drive ft. Kai & Lune', 'Nova Vale');
  assert.deepEqual(b, { title: 'Night Drive', artist: 'Nova Vale', featured: ['Kai', 'Lune'] });
  const c = extractFeatured('Slow Motion', 'Nova Vale feat. Ada Line');
  assert.deepEqual(c, { title: 'Slow Motion', artist: 'Nova Vale', featured: ['Ada Line'] });
  const d = extractFeatured('No Guests', 'Nova Vale');
  assert.deepEqual(d.featured, []);
  assert.equal(d.title, 'No Guests');
});

test('rule: resolveAlias maps known aliases and passes unknown names through', () => {
  const aliases = [{ alias: 'Nova V.', canonical: 'Nova Vale' }, { names: ['The Nova'], canonical: 'Nova Vale' }];
  assert.equal(resolveAlias('nova v.', aliases), 'Nova Vale');
  assert.equal(resolveAlias('THE NOVA', aliases), 'Nova Vale');
  assert.equal(resolveAlias('Nova Vale', aliases), 'Nova Vale');
  assert.equal(resolveAlias('Brand New Name', aliases), 'Brand New Name');
});

test('rule: album artist coalesce with compilation guard', () => {
  assert.deepEqual(coalesceAlbumArtist({ trackArtist: 'Nova Vale', albumArtist: '' }), { albumArtist: 'Nova Vale', compilation: false, reason: 'track_artist' });
  assert.equal(coalesceAlbumArtist({ trackArtist: 'A', albumArtist: 'A & B' }).albumArtist, 'A & B');
  assert.equal(coalesceAlbumArtist({ trackArtist: 'A', albumArtists: ['A', 'B', 'C', 'D'], trackCount: 4 }).albumArtist, 'Various Artists');
  assert.equal(coalesceAlbumArtist({ trackArtist: 'A', compilation: true }).compilation, true);
  assert.equal(coalesceAlbumArtist({ trackArtist: 'A', albumArtists: ['Nova Vale', 'Nova Vale'], trackCount: 2 }).albumArtist, 'Nova Vale');
});

test('rule: disc grouping guard keeps discs separate', () => {
  assert.equal(discGroupKey(7, 1), '7#1');
  assert.equal(discGroupKey(7, 2), '7#2');
  assert.equal(discGroupKey(7, null), '7#1');
  const groups = groupTracksByDisc([
    { id: 1, albumId: 7, discNumber: 1 },
    { id: 2, albumId: 7, discNumber: 2 },
    { id: 3, albumId: 7, discNumber: 2 },
  ]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.find((g) => g.discNumber === 2).trackIds, [2, 3]);
});

test('rule: version detection from title, filename and duration delta', () => {
  assert.equal(detectVersion({ title: 'First Light (Live at Orion)' }).versionType, 'live');
  assert.equal(detectVersion({ title: 'First Light - Remix' }).versionType, 'remix');
  assert.equal(detectVersion({ title: 'First Light (Acoustic)' }).versionType, 'acoustic');
  assert.equal(detectVersion({ title: 'First Light (Demo)' }).versionType, 'demo');
  assert.equal(detectVersion({ title: 'First Light (Remastered 2024)' }).versionType, 'remaster');
  assert.equal(detectVersion({ title: 'First Light (Sped Up)' }).versionType, 'sped_up');
  assert.equal(detectVersion({ title: 'First Light (Slowed + Reverb)' }).versionType, 'slowed');
  assert.equal(detectVersion({ title: 'First Light (Radio Edit)' }).versionType, 'radio_edit');
  assert.equal(detectVersion({ title: 'First Light (Instrumental)' }).versionType, 'instrumental');
  assert.equal(detectVersion({ title: 'First Light (Explicit)' }).versionType, 'explicit');
  assert.equal(detectVersion({ title: 'First Light (Clean)' }).versionType, 'clean');
  assert.equal(detectVersion({ title: 'First Light' }).versionType, 'studio');
  assert.equal(detectVersion({ title: 'Untitled', filename: 'nova_val_untitled_live_2023.mp3' }).versionType, 'live');
  const same = detectVersion({ title: 'Song', durationMs: 200000, referenceDurationMs: 201000 });
  assert.equal(same.differentCut, false);
  const diff = detectVersion({ title: 'Song', durationMs: 260000, referenceDurationMs: 200000 });
  assert.equal(diff.differentCut, true);
  assert.equal(diff.durationDeltaMs, 60000);
});

test('rule: explicit and clean pair detection', () => {
  assert.equal(detectExplicitCleanPair({ title: 'Midnight Run (Explicit)', artist: 'Nova Vale' }, { title: 'Midnight Run (Clean)', artist: 'Nova Vale' }), true);
  assert.equal(detectExplicitCleanPair({ title: 'Midnight Run [Dirty]', artist: 'Nova Vale' }, { title: 'Midnight Run', artist: 'Nova Vale' }), false);
  assert.equal(detectExplicitCleanPair({ title: 'Midnight Run (Explicit)', artist: 'Nova Vale' }, { title: 'Other Song (Clean)', artist: 'Nova Vale' }), false);
  assert.equal(detectExplicitCleanPair({ title: 'Song (Clean)', artist: 'A' }, { title: 'Song (Explicit)', artist: 'B' }), false);
});

test('rule: dates keep precision and never fabricate month or day', () => {
  assert.equal(normalizeDate('2021'), '2021');
  assert.equal(normalizeDate('2021-05'), '2021-05');
  assert.equal(normalizeDate('2021-05-03'), '2021-05-03');
  assert.equal(normalizeDate('May 2021'), null);
  assert.equal(normalizeDate('2021-13'), null);
  assert.equal(normalizeDate('2021-02-30'), null);
  assert.equal(normalizeDate(''), null);
  assert.equal(datePrecision('2021'), 'year');
  assert.equal(datePrecision('2021-05'), 'month');
  assert.equal(datePrecision('2021-05-03'), 'day');
  assert.equal(dateYear('2021-05-03'), 2021);
  assert.equal(datesConflict('2021', '2022'), false);
  assert.equal(datesConflict('2021', '2023'), true);
  assert.equal(datesConflict('2021', null), false);
});

test('rule: display year priority, labels and conflicts', () => {
  // Acceptance case from the brief.
  const leaked = resolveDisplayYear({
    releaseStatus: 'leaked',
    dates: { recorded: '2021', leaked: '2022', uploaded: '2024' },
  });
  assert.equal(leaked.displayYear, 2022);
  assert.equal(leaked.displaySource, 'leaked');
  assert.equal(leaked.displayLabel, 'leaked');
  assert.equal(leaked.conflict, false);
  assert.deepEqual(leaked.detail, { recorded: '2021', leaked: '2022', released: null, uploaded: '2024' });

  assert.equal(resolveDisplayYear({ releaseStatus: 'unreleased', dates: { recorded: '2021', leaked: '2022' } }).displayYear, 2022);
  assert.equal(resolveDisplayYear({ releaseStatus: 'released', dates: { released: '2020', leaked: '2022', recorded: '2021' } }).displayYear, 2020);
  assert.equal(resolveDisplayYear({ releaseStatus: 'leaked', dates: { released: '2020', recorded: '2021' } }).displayYear, 2021, 'no leaked date falls back to recorded');
  const uploadOnly = resolveDisplayYear({ releaseStatus: 'unknown', dates: { uploaded: '2024' } });
  assert.equal(uploadOnly.displayYear, 2024);
  assert.equal(uploadOnly.displaySource, 'uploaded');
  assert.equal(uploadOnly.displayLabel, 'upload year');
  assert.equal(resolveDisplayYear({ releaseStatus: 'unknown', dates: {} }).displayYear, null);

  // Source conflict over one year: no silent pick.
  const conflict = resolveDisplayYear({
    releaseStatus: 'leaked',
    dates: {
      leaked: {
        value: '2022',
        citation: { source: 'MusicBrainz', url: 'https://musicbrainz.org/x' },
        alternatives: [{ value: '2025', citation: { source: 'Wikipedia', url: 'https://en.wikipedia.org/x' } }],
      },
    },
  });
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.displayYear, null);
  assert.equal(conflict.conflicts.length, 1);
  assert.equal(conflict.conflicts[0].a, '2022');
  assert.equal(conflict.conflicts[0].b, '2025');
  assert.equal(conflict.conflicts[0].citations.length, 2);
});

test('rule: source rank hierarchy', () => {
  assert.ok(sourceRank('user_edit', 'title') > sourceRank('musicbrainz', 'title'));
  assert.ok(sourceRank('musicbrainz', 'title') > sourceRank('wikipedia', 'title'));
  assert.ok(sourceRank('wikipedia', 'title') > sourceRank('genius', 'title'));
  assert.ok(sourceRank('genius', 'title') > sourceRank('embedded_tag', 'title'));
  assert.ok(sourceRank('embedded_tag', 'title') > sourceRank('embedded_tag', 'year'));
  assert.ok(sourceRank('embedded_tag', 'year') > sourceRank('filename', 'title'));
  assert.ok(sourceRank('filename', 'title') > sourceRank('youtube_metadata', 'title'));
  assert.equal(sourceRank('open_model_research', 'title'), 40);
});

test('rule: resolveField thresholds, identity conflicts and model review', () => {
  const mb = (value, confidence = 95) => ({ value, sourceType: 'musicbrainz', sourceName: 'MusicBrainz', evidenceTier: 'structured', confidence, quote: 'q' });
  // Structured 90+ auto-apply.
  assert.equal(resolveField({ field: 'album', candidates: [mb('Orbit Sketches', 95)], current: null }).action, 'auto_apply');
  // 75-89 applies with provenance and undo.
  assert.equal(resolveField({ field: 'album', candidates: [mb('Orbit Sketches', 82)], current: null }).action, 'apply_undo');
  // Below 75 queues.
  assert.equal(resolveField({ field: 'album', candidates: [mb('Orbit Sketches', 60)], current: null }).action, 'queue');
  // Identity conflict queues even at 99.
  assert.equal(resolveField({ field: 'title', candidates: [mb('Different Title', 99)], current: 'First Light' }).action, 'queue');
  assert.equal(resolveField({ field: 'title', candidates: [mb('First Light', 99)], current: 'first light' }).action, 'auto_apply');
  // Date year conflict over one year queues.
  assert.equal(resolveField({ field: 'released_date', candidates: [mb('2020', 99)], current: '2024' }).action, 'queue');
  assert.equal(resolveField({ field: 'released_date', candidates: [mb('2020', 99)], current: '2021' }).action, 'auto_apply');
  // Model fields always queue.
  const model = resolveField({ field: 'genre', candidates: [{ value: 'Ambient', sourceType: 'open_model_research', evidenceTier: 'model_inference', confidence: 99 }], current: null });
  assert.equal(model.action, 'queue');
  assert.equal(model.reason, 'model_fields_need_human_review');
  // User edit is never overwritten.
  const user = resolveField({ field: 'title', candidates: [mb('Other', 99), { value: 'My Title', sourceType: 'user_edit', evidenceTier: 'user', confidence: 100 }], current: 'My Title' });
  assert.equal(user.action, 'keep_user');
  // Lower ranked source is rejected with a reason.
  const mixed = resolveField({ field: 'album', candidates: [mb('Album A', 92), { value: 'Album B', sourceType: 'filename', evidenceTier: 'structured', confidence: 100 }], current: null });
  assert.equal(mixed.action, 'auto_apply');
  assert.equal(mixed.value, 'Album A');
  assert.equal(mixed.rejected[0].value, 'Album B');
  assert.equal(mixed.rejected[0].rejectedReason, 'lower_priority_source');
  // Embedded tag cap: low rank caps the effective confidence so a year from tags queues.
  const tagYear = resolveField({ field: 'year', candidates: [{ value: '2019', sourceType: 'embedded_tag', evidenceTier: 'structured', confidence: 100 }], current: null });
  assert.equal(tagYear.confidence, 52);
  assert.equal(tagYear.action, 'queue');
});

test('rule: duplicate detection by hash, fingerprint and fuzzy match', () => {
  const groups = detectDuplicates([
    { id: 1, title: 'First Light', artist: 'Nova Vale', durationMs: 200000, fileHash: 'h1', sourceHash: 's1' },
    { id: 2, title: 'First Light (Copy)', artist: 'Nova Vale', durationMs: 200500, fileHash: 'h2', sourceHash: 's2', musicbrainzRecordingId: 'mb-1' },
    { id: 3, title: 'Different', artist: 'Nova Vale', durationMs: 200000, fileHash: 'h3', sourceHash: 's3', musicbrainzRecordingId: 'mb-1' },
    { id: 4, title: 'First Light', artist: 'Nova Vale', durationMs: 200800, fileHash: 'h4', sourceHash: 's4' },
    { id: 5, title: 'First Light - Live', artist: 'Nova Vale', durationMs: 260000, fileHash: 'h5', sourceHash: 's5' },
    { id: 6, title: 'Same File', artist: 'X', durationMs: 100000, fileHash: 'dup', sourceHash: 'a' },
    { id: 7, title: 'Same File Renamed', artist: 'X', durationMs: 100000, fileHash: 'dup', sourceHash: 'b' },
  ]);
  const find = (kind, ids) => groups.find((g) => g.kind === kind && ids.every((id) => g.trackIds.includes(id)));
  assert.ok(find('fingerprint', [2, 3]), 'same MusicBrainz recording links tracks');
  assert.ok(find('exact_hash', [6, 7]), 'same file hash is an exact duplicate');
  assert.ok(find('fuzzy', [1, 4]), 'same title artist and close duration is a fuzzy duplicate');
  assert.equal(find('fuzzy', [1, 5]), undefined, 'a live version with a big duration delta is not a fuzzy duplicate');
  assert.ok(groups.every((g) => g.trackIds.length >= 2));
});

test('rule: completeness weights sum to 100 and missing fields are listed', () => {
  const total = Object.values(COMPLETENESS_WEIGHTS).reduce((a, b) => a + b, 0);
  assert.equal(total, 100);
  const empty = completenessScore({});
  assert.equal(empty.score, 0);
  assert.ok(empty.missing.includes('title'));
  assert.ok(empty.missing.includes('cover'));
  const full = completenessScore({
    title: 'First Light',
    artist: 'Nova Vale',
    musicbrainzRecordingId: 'mb-1',
    releasedDate: '2021-05-03',
    releaseStatus: 'released',
    recordedDate: '2021',
    credits: [{ role: 'primary_artist' }, { role: 'producer' }],
    cover: true,
    lyrics: true,
    bpm: 92,
    musicalKey: 'C minor',
    loudnessLufs: -9.5,
    genre: 'Ambient',
    language: 'en',
    moodTags: ['calm'],
  });
  assert.equal(full.score, 100);
  assert.deepEqual(full.missing, []);
  const partial = completenessScore({ title: 'X', artist: 'Y', cover: true, credits: [{ role: 'primary_artist' }] });
  assert.equal(partial.sections.identity.score, 15);
  assert.equal(partial.sections.cover.score, 10);
  assert.equal(partial.sections.credits.score, 0, 'artist credit alone does not count as craft credit');
  assert.equal(partial.score, 25);
});
