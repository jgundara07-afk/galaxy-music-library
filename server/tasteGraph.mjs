import { AppError } from './errors.mjs';

/**
 * Taste graph and "AI DJ lite" (Slice 6 item 5).
 *
 * Everything here is local and offline. It reads the real `plays` table and
 * explicit local feedback stored in settings. It uses simple, readable rules:
 * no machine learning, no model call, no network request. A pick's reason is
 * built only from real counts in this database.
 */

export const TASTE_MIN_PLAYS = 5;
const FEEDBACK_KEY = 'tasteFeedback';

function emptyFeedback() {
  return {
    skippedTrackIds: [],
    lessLikeTrackIds: [],
    lessLikeArtists: [],
    lessLikeGenres: [],
  };
}

function readFeedback(store) {
  try {
    const raw = JSON.parse(store.getSetting(FEEDBACK_KEY, '{}'));
    const base = emptyFeedback();
    for (const key of Object.keys(base)) {
      if (Array.isArray(raw?.[key])) base[key] = raw[key].filter((value) => value !== null && value !== undefined);
    }
    return base;
  } catch {
    return emptyFeedback();
  }
}

function saveFeedback(store, feedback) {
  store.setSetting(FEEDBACK_KEY, JSON.stringify(feedback));
  return feedback;
}

function feedbackSummary(feedback) {
  return {
    skippedTrackIds: feedback.skippedTrackIds,
    lessLikeTrackIds: feedback.lessLikeTrackIds,
    lessLikeArtists: feedback.lessLikeArtists,
    lessLikeGenres: feedback.lessLikeGenres,
    counts: {
      skipped: feedback.skippedTrackIds.length,
      lessLikeTracks: feedback.lessLikeTrackIds.length,
      lessLikeArtists: feedback.lessLikeArtists.length,
      lessLikeGenres: feedback.lessLikeGenres.length,
    },
  };
}

function readPlayRows(store) {
  return store.db
    .prepare(
      `SELECT p.session_id, p.track_id, p.started_at, p.updated_at, p.ms_played, p.completed, p.counted,
              t.title, t.genre, t.duration_ms, ar.name AS artist_name, al.title AS album_title
       FROM plays p
       JOIN tracks t ON t.id = p.track_id
       JOIN artists ar ON ar.id = t.artist_id
       LEFT JOIN albums al ON al.id = t.album_id
       ORDER BY p.started_at DESC, p.id DESC`,
    )
    .all();
}

function ratio(part, whole) {
  return whole > 0 ? part / whole : 0;
}

function analysePlays(store) {
  const rows = readPlayRows(store);
  const trackStats = new Map();
  const artistStats = new Map();
  const genreStats = new Map();
  let completedCount = 0;
  let countedPlays = 0;
  let skippedCount = 0;
  let partialCount = 0;

  for (const row of rows) {
    const counted = Number(row.counted) === 1;
    const completed = Number(row.completed) === 1;
    const skipped = !counted && !completed;
    if (counted) countedPlays += 1;
    if (completed) completedCount += 1;
    if (skipped) skippedCount += 1;
    if (counted && !completed) partialCount += 1;
    const trackId = Number(row.track_id);
    const artist = String(row.artist_name || 'Unknown artist');
    const genreRaw = String(row.genre || '').trim();
    const genreKey = genreRaw.toLowerCase();
    const msPlayed = Number(row.ms_played) || 0;

    const track = trackStats.get(trackId) || {
      trackId,
      title: row.title,
      artist,
      album: row.album_title || null,
      genre: genreRaw || null,
      sessions: 0,
      countedPlays: 0,
      completed: 0,
      skipped: 0,
      msPlayed: 0,
      lastPlayedAt: row.started_at,
    };
    track.sessions += 1;
    if (counted) track.countedPlays += 1;
    if (completed) track.completed += 1;
    if (skipped) track.skipped += 1;
    track.msPlayed += msPlayed;
    if (row.started_at > track.lastPlayedAt) track.lastPlayedAt = row.started_at;
    trackStats.set(trackId, track);

    const artistEntry = artistStats.get(artist) || { artist, sessions: 0, countedPlays: 0, completed: 0, skipped: 0, msPlayed: 0 };
    artistEntry.sessions += 1;
    if (counted) artistEntry.countedPlays += 1;
    if (completed) artistEntry.completed += 1;
    if (skipped) artistEntry.skipped += 1;
    artistEntry.msPlayed += msPlayed;
    artistStats.set(artist, artistEntry);

    if (genreRaw) {
      const genreEntry = genreStats.get(genreKey) || { genre: genreRaw, sessions: 0, countedPlays: 0, completed: 0, skipped: 0, msPlayed: 0 };
      genreEntry.sessions += 1;
      if (counted) genreEntry.countedPlays += 1;
      if (completed) genreEntry.completed += 1;
      if (skipped) genreEntry.skipped += 1;
      genreEntry.msPlayed += msPlayed;
      genreStats.set(genreKey, genreEntry);
    }
  }

  return { rows, trackStats, artistStats, genreStats, completedCount, countedPlays, skippedCount, partialCount };
}

function withRates(entry) {
  return {
    ...entry,
    finishRate: ratio(entry.completed, entry.sessions),
    finishPercent: Math.round(ratio(entry.completed, entry.sessions) * 100),
  };
}

export function computeTasteGraph(store) {
  const analysis = analysePlays(store);
  const { rows, trackStats, artistStats, genreStats } = analysis;
  const feedback = readFeedback(store);
  const enoughData = analysis.countedPlays >= TASTE_MIN_PLAYS;
  const message = enoughData
    ? null
    : `Not enough plays yet. Play at least ${TASTE_MIN_PLAYS} tracks (or about half of each) to build your taste graph. You have ${analysis.countedPlays} so far.`;

  const bySessionsThenName = (a, b) => b.countedPlays - a.countedPlays || b.sessions - a.sessions || (a.artist || a.genre || '').localeCompare(b.artist || b.genre || '');
  const topArtists = [...artistStats.values()].map(withRates).sort(bySessionsThenName).slice(0, 5);
  const topGenres = [...genreStats.values()].map(withRates).sort(bySessionsThenName).slice(0, 5);
  const topTracks = [...trackStats.values()]
    .map((entry) => ({ ...entry, completionRate: ratio(entry.completed, entry.sessions), completionPercent: Math.round(ratio(entry.completed, entry.sessions) * 100) }))
    .sort((a, b) => b.countedPlays - a.countedPlays || b.completed - a.completed || a.title.localeCompare(b.title))
    .slice(0, 5);
  const recent = rows.slice(0, 8).map((row) => {
    const counted = Number(row.counted) === 1;
    const completed = Number(row.completed) === 1;
    return {
      sessionId: row.session_id,
      trackId: Number(row.track_id),
      title: row.title,
      artist: row.artist_name,
      playedAt: row.started_at,
      msPlayed: Number(row.ms_played) || 0,
      counted,
      completed,
      skipped: !counted && !completed,
    };
  });

  return {
    enoughData,
    minPlays: TASTE_MIN_PLAYS,
    message,
    localOnly: true,
    network: false,
    model: false,
    machineLearning: false,
    summary: {
      sessionCount: rows.length,
      countedPlays: analysis.countedPlays,
      completedCount: analysis.completedCount,
      skippedCount: analysis.skippedCount,
      partialCount: analysis.partialCount,
      completionRate: ratio(analysis.completedCount, rows.length),
      completionPercent: Math.round(ratio(analysis.completedCount, rows.length) * 100),
      listeningMs: rows.reduce((sum, row) => sum + (Number(row.ms_played) || 0), 0),
      uniqueTracks: trackStats.size,
      uniqueArtists: artistStats.size,
      uniqueGenres: genreStats.size,
    },
    topArtists,
    topGenres,
    topTracks,
    recent,
    feedback: feedbackSummary(feedback),
  };
}

function sameKey(a, b) {
  return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
}

export function recordTasteFeedback(store, input = {}) {
  const action = String(input.action || '').trim();
  const trackId = Number(input.trackId);
  if (!Number.isFinite(trackId) || trackId <= 0) {
    throw new AppError('taste_track_required', 'Choose a track for this feedback.', {
      status: 400,
      recovery: 'Pick a DJ queue entry, then choose skip or less like this.',
    });
  }
  const track = store.getTrack(trackId);
  if (!track) {
    throw new AppError('track_not_found', 'That track is no longer in your library.', {
      status: 404,
      recovery: 'Go back to Taste and DJ and refresh the queue.',
    });
  }
  const feedback = readFeedback(store);
  if (action === 'skip') {
    if (!feedback.skippedTrackIds.includes(trackId)) feedback.skippedTrackIds.push(trackId);
  } else if (action === 'less_like') {
    if (!feedback.lessLikeTrackIds.includes(trackId)) feedback.lessLikeTrackIds.push(trackId);
    if (track.artist && !feedback.lessLikeArtists.some((name) => sameKey(name, track.artist))) feedback.lessLikeArtists.push(track.artist);
    if (track.genre && !feedback.lessLikeGenres.some((name) => sameKey(name, track.genre))) feedback.lessLikeGenres.push(track.genre);
  } else {
    throw new AppError('taste_action_invalid', 'That feedback action is not supported.', {
      status: 400,
      recovery: 'Use skip or less like this on a DJ queue entry.',
    });
  }
  saveFeedback(store, feedback);
  return { action, trackId, feedback: feedbackSummary(feedback) };
}

function plainArtistReason(artist, completed, sessions) {
  return `You finish this artist ${Math.round(ratio(completed, sessions) * 100)}% of the time (${completed} of ${sessions} ${sessions === 1 ? 'session' : 'sessions'}).`;
}

function plural(n, word) {
  return `${n} ${n === 1 ? word : `${word}s`}`;
}

export function buildDjQueue(store, options = {}) {
  const analysis = analysePlays(store);
  const feedback = readFeedback(store);
  const graph = computeTasteGraph(store);
  const currentTrackId = Number(options.currentTrackId);
  const alreadyPlaying = Number.isFinite(currentTrackId) && currentTrackId > 0 ? currentTrackId : null;

  const skippedSet = new Set(feedback.skippedTrackIds.map(Number));
  const lessTrackSet = new Set(feedback.lessLikeTrackIds.map(Number));
  const lessArtists = feedback.lessLikeArtists.map((name) => String(name).toLowerCase());
  const lessGenres = feedback.lessLikeGenres.map((name) => String(name).toLowerCase());

  const base = {
    enoughData: graph.enoughData,
    minPlays: graph.minPlays,
    message: graph.message,
    localOnly: true,
    network: false,
    model: false,
    machineLearning: false,
    feedback: graph.feedback,
    excludedCount: 0,
    picks: [],
  };
  if (!graph.enoughData) {
    return { ...base, message: graph.message, ruleNote: 'No DJ picks are made until there are enough real plays.' };
  }

  const candidates = store
    .listTracks()
    .filter((track) => {
      if (alreadyPlaying !== null && track.id === alreadyPlaying) return false;
      if (skippedSet.has(track.id) || lessTrackSet.has(track.id)) return false;
      if (lessArtists.includes(String(track.artist || '').toLowerCase())) return false;
      if (track.genre && lessGenres.includes(String(track.genre).toLowerCase())) return false;
      return true;
    })
    .map((track) => {
      const artist = analysis.artistStats.get(track.artist) || null;
      const genreKey = String(track.genre || '').trim().toLowerCase();
      const genre = genreKey ? analysis.genreStats.get(genreKey) || null : null;
      const trackStat = analysis.trackStats.get(track.id) || null;
      let score = 0;
      let reason = '';

      if (artist && artist.sessions > 0) {
        const finishRate = ratio(artist.completed, artist.sessions);
        score += finishRate * 40 + Math.min(artist.countedPlays, 5);
        reason = plainArtistReason(track.artist, artist.completed, artist.sessions);
      }
      if (genre && genre.countedPlays > 0) {
        score += Math.min(genre.countedPlays, 10) * 2;
        if (!reason) reason = `You have played ${genre.genre} ${plural(genre.countedPlays, 'time')}.`;
      }
      if (trackStat && trackStat.sessions > 0) {
        score += Math.min(trackStat.countedPlays, 5) * 6 + Math.min(trackStat.completed, 3) * 2 - Math.min(trackStat.skipped, 3) * 4;
        if (trackStat.skipped > trackStat.completed && trackStat.skipped > 0) {
          reason = `You skipped this track ${plural(trackStat.skipped, 'time')} before and finished it ${plural(trackStat.completed, 'time')}.`;
        } else if (!reason && trackStat.countedPlays > 0) {
          reason = `You have played this track ${plural(trackStat.countedPlays, 'time')}.`;
        }
      }
      if (track.liked) {
        score += 5;
        if (!reason) reason = 'You liked this track.';
      }
      if (!reason) reason = 'You have not played this track or artist yet; it is next in your library.';
      return { track, score, reason, trackStat, artist, genre };
    });

  candidates.sort((a, b) => b.score - a.score || a.track.title.localeCompare(b.track.title) || a.track.id - b.track.id);
  const picks = candidates.slice(0, 10).map((entry, index) => ({
    rank: index + 1,
    trackId: entry.track.id,
    title: entry.track.title,
    artist: entry.track.artist,
    album: entry.track.album,
    genre: entry.track.genre,
    reason: entry.reason,
    signals: {
      artistSessions: entry.artist?.sessions || 0,
      artistCompleted: entry.artist?.completed || 0,
      artistFinishPercent: entry.artist ? Math.round(ratio(entry.artist.completed, entry.artist.sessions) * 100) : null,
      genreCountedPlays: entry.genre?.countedPlays || 0,
      trackCountedPlays: entry.trackStat?.countedPlays || 0,
      trackSkipped: entry.trackStat?.skipped || 0,
      liked: Boolean(entry.track.liked),
    },
  }));

  return {
    ...base,
    ruleNote: 'Picked by simple local rules from your real play counts, finishes, skips and genres. No machine learning and no model call.',
    excludedCount: store.listTracks().length - candidates.length,
    picks,
    message: picks.length === 0 ? 'No tracks are left for the DJ queue after your skip and less-like feedback. Reset feedback in the panel or play from the library.' : null,
  };
}

export function resetTasteFeedback(store) {
  saveFeedback(store, emptyFeedback());
  return { feedback: feedbackSummary(emptyFeedback()) };
}
