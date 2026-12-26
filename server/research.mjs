/**
 * Slice 4 open-model research.
 * Three model lanes (local Ollama/llama.cpp, optional OpenRouter cloud, no
 * model), fetched public sources with robots/rate-limit/cache, strict JSON
 * validation, prompt-injection defense, privacy allowlist and job cost logs.
 * Model fields never apply themselves: accepted fields queue for review.
 */
import { researchStatus } from './doctor.mjs';
import {
  RESEARCH_JSON_SCHEMA,
  RESEARCH_SYSTEM_PROMPT,
  RESEARCH_FIELDS,
  RESEARCH_FIELD_NAMES,
  CLOUD_PRIVACY_LABEL,
  LOCAL_PRIVACY_LABEL,
  CLOUD_RATES,
  buildQueryPlanFromTrack,
  buildLocalPrompt,
  buildCloudMessages,
  buildCloudPayload,
  validateResearchOutput,
  estimateCloudCostCents,
  cloudActualCostCents,
  sourceTierFor,
  tierForSourceUrl,
  isAllowedSourceUrl,
  isLoopbackEndpoint,
  isRobotsAllowed,
  parseRobotsTxt,
  stripHtmlToText,
  extractHtmlTitle,
  sha256Hex,
} from './researchCore.mjs';

export {
  RESEARCH_FIELDS,
  RESEARCH_FIELD_NAMES,
  CLOUD_PRIVACY_LABEL,
  LOCAL_PRIVACY_LABEL,
  buildQueryPlanFromTrack,
  validateResearchOutput,
  estimateCloudCostCents,
  cloudActualCostCents,
  buildCloudPayload,
};

const nowIso = () => new Date().toISOString();
const USER_AGENT = 'GalaxyMusicLibrary/0.2 (local research; respects robots.txt)';

const lastRequestByHost = new Map();
const robotsByOrigin = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHost(host, rateLimitMs) {
  const limit = Math.max(0, Number(rateLimitMs) || 0);
  if (limit <= 0) return;
  const last = lastRequestByHost.get(host) || 0;
  const elapsed = Date.now() - last;
  if (elapsed < limit) await sleep(limit - elapsed);
  lastRequestByHost.set(host, Date.now());
}

function mapSourceRow(row) {
  if (!row) return null;
  return {
    url: row.url,
    title: row.title || row.url,
    retrievedAt: row.retrieved_at,
    excerpt: row.excerpt,
    hash: row.content_hash,
    tier: row.source_rank || tierForSourceUrl(row.url),
    fixture: Boolean(row.fixture),
  };
}

/** Store a fetched or fixture source row. Returns the normalized source. */
export function storeResearchSource(store, source) {
  if (!source || !String(source.url || '').trim()) return null;
  const url = String(source.url).trim();
  const excerpt = String(source.excerpt || '').trim();
  const retrievedAt = source.retrievedAt || nowIso();
  const hash = source.hash || sha256Hex(excerpt);
  const tier = source.tier || tierForSourceUrl(url);
  const row = {
    url,
    title: String(source.title || url).slice(0, 300),
    retrieved_at: retrievedAt,
    excerpt,
    content_hash: hash,
    source_rank: ['official', 'structured', 'reference', 'fan'].includes(tier) ? tier : tierForSourceUrl(url),
    fixture: source.fixture ? 1 : 0,
  };
  store.db
    .prepare(
      `INSERT INTO research_sources (url, title, retrieved_at, excerpt, content_hash, source_rank, fixture)
       VALUES (@url, @title, @retrieved_at, @excerpt, @content_hash, @source_rank, @fixture)
       ON CONFLICT(url) DO UPDATE SET
         title = excluded.title,
         retrieved_at = excluded.retrieved_at,
         excerpt = excluded.excerpt,
         content_hash = excluded.content_hash,
         source_rank = excluded.source_rank,
         fixture = excluded.fixture`,
    )
    .run(row);
  return mapSourceRow(store.db.prepare('SELECT * FROM research_sources WHERE url = ?').get(url));
}

export function listResearchSources(store, limit = 50) {
  return store.db
    .prepare('SELECT * FROM research_sources ORDER BY id DESC LIMIT ?')
    .all(Math.max(1, Math.min(500, Number(limit) || 50)))
    .map(mapSourceRow);
}

async function fetchJsonWithTimeout(fetchImpl, url, options = {}, timeoutMs = 8000) {
  const response = await fetchImpl(url, {
    ...options,
    headers: { 'User-Agent': USER_AGENT, ...(options.headers || {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
  return response;
}

async function robotsForOrigin(store, origin, options) {
  if (robotsByOrigin.has(origin)) return robotsByOrigin.get(origin);
  const fetchImpl = options.fetchImpl || fetch;
  const rateLimitMs = options.rateLimitMs ?? 1000;
  const timeoutMs = Number(options.networkTimeoutMs) || 8000;
  let rules = { disallow: [], allow: [] };
  try {
    const host = new URL(origin).hostname.toLowerCase();
    await waitForHost(host, rateLimitMs);
    const response = await fetchJsonWithTimeout(fetchImpl, `${origin}/robots.txt`, { headers: { Accept: 'text/plain' } }, timeoutMs);
    if (response.ok) rules = parseRobotsTxt(await response.text());
    else if (response.status === 401 || response.status === 403) rules = { disallow: ['/'], allow: [] };
  } catch {
    rules = { disallow: [], allow: [] };
  }
  robotsByOrigin.set(origin, rules);
  return rules;
}

/**
 * Fetch one allowlisted public source. Respects robots.txt, per-host rate
 * limit and the research_sources cache. Never bypasses paywalls or DRM.
 */
export async function fetchResearchSource(store, rawUrl, options = {}) {
  let url;
  try {
    url = new URL(String(rawUrl || '').trim());
  } catch {
    return { ok: false, error: 'invalid_url' };
  }
  if (!isAllowedSourceUrl(url.toString(), options.extraAllowedHosts || [])) {
    return { ok: false, error: 'source_not_allowlisted', url: url.toString() };
  }
  const cached = store.db.prepare('SELECT * FROM research_sources WHERE url = ?').get(url.toString());
  if (cached && !options.refresh) return { ok: true, source: mapSourceRow(cached), cached: true };
  const offline = Boolean(options.offline ?? (process.env.GALAXY_OFFLINE === '1' && !options.fetchImpl));
  if (offline) return { ok: false, error: 'offline', url: url.toString() };
  const fetchImpl = options.fetchImpl || fetch;
  if (typeof fetchImpl !== 'function') return { ok: false, error: 'offline', url: url.toString() };
  const timeoutMs = Number(options.networkTimeoutMs) || 8000;
  const rateLimitMs = options.rateLimitMs ?? 1000;
  const origin = url.origin;
  const rules = await robotsForOrigin(store, origin, options);
  if (!isRobotsAllowed(rules, url.pathname)) {
    return { ok: false, error: 'robots_disallowed', url: url.toString() };
  }
  try {
    await waitForHost(url.hostname.toLowerCase(), rateLimitMs);
    const response = await fetchJsonWithTimeout(
      fetchImpl,
      url.toString(),
      { headers: { Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9', 'User-Agent': USER_AGENT }, redirect: 'follow' },
      timeoutMs,
    );
    if (!response.ok) return { ok: false, error: `http_${response.status}`, url: url.toString() };
    const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
    const raw = await response.text();
    const text = contentType.includes('json') ? raw : stripHtmlToText(raw);
    const excerpt = String(text || '').slice(0, Number(options.excerptLimit) || 4000);
    const title = extractHtmlTitle(raw) || url.hostname;
    const source = storeResearchSource(store, {
      url: url.toString(),
      title,
      excerpt,
      retrievedAt: nowIso(),
      tier: tierForSourceUrl(url.toString()),
      fixture: false,
    });
    return { ok: true, source, cached: false };
  } catch (error) {
    const code = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : error?.cause?.code || error?.message || 'network_error';
    return { ok: false, error: String(code), url: url.toString() };
  }
}

function parseModelJson(content) {
  let text = String(content ?? '').trim();
  if (!text) throw new Error('empty model response');
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('model response is not JSON');
  return JSON.parse(text.slice(start, end + 1));
}

function openAiChatUrl(endpoint) {
  const base = String(endpoint || '').replace(/\/+$/, '');
  return /\/v1$/i.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
}

function extractContent(payload) {
  if (!payload || typeof payload !== 'object') return { content: '', usage: null };
  const usage = payload.usage || null;
  if (payload.message && typeof payload.message.content === 'string') return { content: payload.message.content, usage };
  if (payload.choices && payload.choices[0]?.message?.content != null) return { content: String(payload.choices[0].message.content), usage };
  if (typeof payload.response === 'string') return { content: payload.response, usage };
  if (payload.fields && typeof payload.fields === 'object') return { content: JSON.stringify(payload), usage };
  if (typeof payload.content === 'string') return { content: payload.content, usage };
  return { content: '', usage };
}

async function requestModelOnce({ kind, endpoint, model, messages, apiKey, fetchImpl, timeoutMs }) {
  const impl = fetchImpl || fetch;
  let url;
  let body;
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (kind === 'ollama') {
    url = `${String(endpoint).replace(/\/+$/, '')}/api/chat`;
    body = {
      model,
      stream: false,
      format: RESEARCH_JSON_SCHEMA,
      options: { temperature: 0.1 },
      messages: [
        { role: 'system', content: messages.system || RESEARCH_SYSTEM_PROMPT },
        { role: 'user', content: messages.user },
      ],
    };
  } else {
    url = openAiChatUrl(endpoint);
    body = {
      model,
      temperature: 0.1,
      stream: false,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'galaxy_research', strict: true, schema: RESEARCH_JSON_SCHEMA },
      },
      messages: [
        { role: 'system', content: messages.system || RESEARCH_SYSTEM_PROMPT },
        { role: 'user', content: messages.user },
      ],
    };
  }
  const response = await impl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Number(timeoutMs) || 15000),
  });
  if (!response.ok) {
    const error = new Error(`model endpoint answered HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  const payload = await response.json();
  const extracted = extractContent(payload);
  if (!extracted.content) throw new Error('model response had no JSON content');
  return { ...extracted, raw: payload };
}

async function callModelWithRetry(store, jobId, config) {
  let attempts = 0;
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    attempts = attempt;
    store.db.prepare('UPDATE enrichment_jobs SET attempts = ? WHERE id = ?').run(attempts, Number(jobId));
    try {
      const response = await requestModelOnce(config);
      const output = parseModelJson(response.content);
      return { ok: true, output, usage: response.usage, raw: response.raw, attempts };
    } catch (error) {
      const code = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : error?.message || 'model call failed';
      lastError = String(code).slice(0, 240);
    }
  }
  return { ok: false, attempts, error: lastError || 'model call failed' };
}

function startResearchJob(store, trackId, lane, model) {
  const ts = nowIso();
  const info = store.db
    .prepare(
      `INSERT INTO enrichment_jobs (track_id, kind, status, attempts, cost_cents, model, lane, started_at, created_at)
       VALUES (?, 'research', 'running', 0, 0, ?, ?, ?, ?)`,
    )
    .run(trackId == null ? null : Number(trackId), model || null, lane || 'none', ts, ts);
  return Number(info.lastInsertRowid);
}

function finishResearchJob(store, jobId, status, { error = null, costCents = 0, attempts = null } = {}) {
  const row = store.db.prepare('SELECT attempts FROM enrichment_jobs WHERE id = ?').get(Number(jobId));
  const nextAttempts = attempts == null ? Number(row?.attempts || 0) : attempts;
  store.db
    .prepare('UPDATE enrichment_jobs SET status = ?, attempts = ?, cost_cents = ?, finished_at = ?, error = ? WHERE id = ?')
    .run(status, nextAttempts, Number(costCents) || 0, nowIso(), error, Number(jobId));
  return getResearchJob(store, jobId);
}

export function getResearchJob(store, jobId) {
  const row = store.db.prepare('SELECT * FROM enrichment_jobs WHERE id = ?').get(Number(jobId));
  return row ? mapJobRow(row) : null;
}

function mapJobRow(row) {
  return {
    id: Number(row.id),
    trackId: row.track_id == null ? null : Number(row.track_id),
    kind: row.kind,
    status: row.status,
    attempts: Number(row.attempts),
    costCents: Number(row.cost_cents),
    model: row.model,
    lane: row.lane,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    error: row.error,
  };
}

export function listResearchJobs(store, limit = 20) {
  return store.db
    .prepare("SELECT * FROM enrichment_jobs WHERE kind = 'research' ORDER BY id DESC LIMIT ?")
    .all(Math.max(1, Math.min(200, Number(limit) || 20)))
    .map(mapJobRow);
}

function spentCloudTodayCents(store) {
  try {
    const row = store.db
      .prepare("SELECT COALESCE(SUM(cost_cents), 0) AS total FROM enrichment_jobs WHERE kind = 'research' AND lane = 'cloud' AND created_at >= date('now')")
      .get();
    return Number(row?.total) || 0;
  } catch {
    return 0;
  }
}

function creditCount(store, trackId) {
  return Number(store.db.prepare('SELECT COUNT(*) AS n FROM track_credits WHERE track_id = ?').get(Number(trackId))?.n || 0);
}

function sampleCount(store, trackId) {
  return Number(store.db.prepare('SELECT COUNT(*) AS n FROM track_samples WHERE track_id = ?').get(Number(trackId))?.n || 0);
}

function currentSnapshot(store, trackId) {
  const row = store.db.prepare('SELECT * FROM tracks WHERE id = ?').get(Number(trackId));
  const track = store.getTrack(trackId);
  if (!row) return {};
  return {
    title: row.title,
    artist: track?.artist || null,
    album: track?.album || null,
    genre: row.genre,
    year: row.year,
    recorded_date: row.recorded_date,
    leaked_date: row.leaked_date,
    released_date: row.released_date,
    uploaded_date: row.uploaded_date,
    release_status: row.release_status,
    version_type: row.version_type,
    era: row.era,
    language: row.language,
  };
}

function rejectedProposals(validation, meta = {}) {
  if (!validation || !Array.isArray(validation.rejected)) return [];
  return validation.rejected.map((entry) => ({
    field: entry.field || null,
    value: entry.value ?? null,
    url: entry.url || null,
    reason: entry.reason || 'rejected_by_validator',
    rejected: true,
    sourceType: 'validator_reject',
    source: 'Validator reject',
    sourceName: 'Validator reject',
    model: meta.model || null,
    lane: meta.lane || null,
    fixture: Boolean(meta.fixture),
    explanation: `Rejected by the validator (${entry.reason || 'rejected_by_validator'}). Not applied. The track row is unchanged.`,
  }));
}

function queueResearchReview(store, trackId, validation, meta = {}) {
  if (!validation || validation.accepted.length === 0) return null;
  const citations = validation.citations.map((entry) => ({
    ...entry,
    source: entry.source || meta.sourceName || 'Research citation',
    sourceName: entry.source || meta.sourceName || 'Research citation',
    sourceType: 'open_model_research',
    model: meta.model || null,
    lane: meta.lane || null,
    fixture: Boolean(entry.fixture || meta.fixture),
    explanation: `${meta.fixture ? 'Fixture transcript (not live)' : 'Model research'}; citation checked by validator. Candidate only, not applied.`,
  }));
  const rejected = rejectedProposals(validation, meta);
  const confidence = Math.max(...validation.accepted.map((entry) => Number(entry.confidence) || 0), 0);
  const existing = store.db
    .prepare("SELECT * FROM metadata_reviews WHERE track_id = ? AND status = 'pending' AND kind = 'research' ORDER BY id DESC LIMIT 1")
    .get(Number(trackId));
  const snapshot = currentSnapshot(store, trackId);
  if (existing) {
    const prevCandidate = JSON.parse(existing.candidate_json || '{}');
    const prevCitations = JSON.parse(existing.candidates_json || '[]');
    const fields = new Set([...citations.map((c) => c.field), ...rejected.map((c) => c.field).filter(Boolean)]);
    const mergedCitations = [...prevCitations.filter((c) => !c.rejected && !fields.has(c.field)), ...citations, ...rejected];
    const candidate = { ...prevCandidate, ...validation.fields };
    store.db
      .prepare('UPDATE metadata_reviews SET confidence = ?, current_json = ?, candidate_json = ?, candidates_json = ? WHERE id = ?')
      .run(Math.max(Number(existing.confidence) || 0, confidence), JSON.stringify(snapshot), JSON.stringify(candidate), JSON.stringify(mergedCitations), Number(existing.id));
    return Number(existing.id);
  }
  const review = store.createReview({
    trackId,
    kind: 'research',
    confidence,
    current: snapshot,
    candidate: validation.fields,
    candidates: [...citations, ...rejected],
  });
  return review.id;
}

function collectCitationUrls(output) {
  const urls = new Set();
  if (!output || typeof output !== 'object' || !output.fields || typeof output.fields !== 'object') return [];
  for (const entry of Object.values(output.fields)) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.citation?.url) urls.add(String(entry.citation.url));
    if (Array.isArray(entry.value)) {
      for (const item of entry.value) {
        if (item?.citation?.url) urls.add(String(item.citation.url));
      }
    }
  }
  return [...urls];
}

async function gatherSources(store, plan, options, initialSources = []) {
  const byUrl = new Map();
  for (const source of initialSources) {
    const stored = storeResearchSource(store, { ...source, fixture: Boolean(source.fixture) });
    if (stored) byUrl.set(stored.url, stored);
  }
  if (Array.isArray(options.sourceUrls)) {
    for (const url of options.sourceUrls) {
      const result = await fetchResearchSource(store, url, options);
      if (result.ok) byUrl.set(result.source.url, result.source);
    }
  }
  return byUrl;
}

async function fetchCitedSources(store, output, byUrl, options) {
  for (const url of collectCitationUrls(output)) {
    if (byUrl.has(url)) continue;
    if (String(url).startsWith('fixture://')) continue;
    const result = await fetchResearchSource(store, url, options);
    if (result.ok) byUrl.set(result.source.url, result.source);
  }
}

function summarizeSources(byUrl) {
  return [...byUrl.values()].map((source) => ({
    url: source.url,
    title: source.title,
    retrievedAt: source.retrievedAt,
    hash: source.hash,
    tier: sourceTierFor(source),
    fixture: Boolean(source.fixture),
    excerptLength: String(source.excerpt || '').length,
  }));
}

function builtInFixture(plan) {
  const source = {
    url: 'fixture://galaxy-demo/research-transcript',
    title: 'Fixture transcript (not live)',
    tier: 'reference',
    fixture: true,
    excerpt:
      '[FIXTURE - not live] Fixture research transcript for the demo track. Paper Satellites is an unreleased demo. Leaked on March 14, 2022.',
  };
  const cite = (quote) => ({ url: source.url, quote });
  const fields = {
    year: { value: 2022, citation: cite('Leaked on March 14, 2022.'), confidence: 60 },
    leaked_date: { value: '2022-03-14', citation: cite('Leaked on March 14, 2022.'), confidence: 62 },
    release_status: { value: 'leaked', citation: cite('Paper Satellites is an unreleased demo.'), confidence: 60 },
  };
  return { sources: [source], transcript: { fields } };
}

function makeSummary(base, extra = {}) {
  return {
    trackId: base.trackId,
    jobId: base.jobId,
    lane: base.lane,
    model: base.model || null,
    available: Boolean(base.available),
    fixture: Boolean(base.fixture),
    label: base.label,
    error: base.error || null,
    estimatedCostCents: Number(base.estimatedCostCents) || 0,
    actualCostCents: Number(base.actualCostCents) || 0,
    fields: base.fields || {},
    accepted: base.accepted || [],
    rejected: base.rejected || [],
    reviewId: base.reviewId ?? null,
    queued: base.reviewId ? [base.reviewId] : [],
    applied: [],
    missingFields: base.missingFields || [],
    sources: base.sources || [],
    job: base.job || null,
    ...extra,
  };
}

/**
 * Runs research for one track. Model output is validated and only queued for
 * review; this function never writes a metadata field to the track.
 */
export async function runResearch(store, trackId, options = {}) {
  const track = store.getTrack(trackId);
  if (!track) return null;
  const row = store.db.prepare('SELECT * FROM tracks WHERE id = ?').get(Number(trackId));
  let aliases = [];
  try {
    const artist = store.db.prepare('SELECT aliases_json FROM artists WHERE id = ?').get(Number(track.artistId));
    aliases = artist?.aliases_json ? JSON.parse(artist.aliases_json) : [];
    if (!Array.isArray(aliases)) aliases = [];
  } catch {
    aliases = [];
  }
  const plan = buildQueryPlanFromTrack({
    track,
    row,
    aliases,
    creditCount: creditCount(store, trackId),
    sampleCount: sampleCount(store, trackId),
  });

  const fixtureRequested = options.fixtureTranscript === true || (options.fixture && typeof options.fixture === 'object');
  if (fixtureRequested) {
    const fixture = options.fixture && typeof options.fixture === 'object' ? options.fixture : builtInFixture(plan);
    const jobId = startResearchJob(store, trackId, 'fixture', 'fixture-transcript');
    try {
      const byUrl = await gatherSources(store, plan, { ...options, offline: true }, fixture.sources || []);
      const fixtureSources = [...byUrl.values()].map((source) => ({ ...source, fixture: true }));
      const transcript =
        fixture.transcript && typeof fixture.transcript === 'object' && fixture.transcript.fields
          ? fixture.transcript
          : { fields: fixture.transcript || fixture.fields || {} };
      const allowed = new Set(plan.missingFields);
      const fields = Object.fromEntries(Object.entries(transcript.fields || {}).filter(([field]) => allowed.has(field)));
      const validation = validateResearchOutput({ fields }, fixtureSources, { allowedFields: plan.missingFields });
      const reviewId = queueResearchReview(store, trackId, validation, {
        sourceName: 'Fixture transcript (not live)',
        model: 'fixture-transcript',
        lane: 'fixture',
        fixture: true,
      });
      const job = finishResearchJob(store, jobId, 'done', { attempts: 1, costCents: 0, error: null });
      return makeSummary({
        trackId: Number(trackId),
        jobId,
        lane: 'fixture',
        model: 'fixture-transcript',
        available: true,
        fixture: true,
        label: 'Fixture transcript (not live). Research fields are queued for review; nothing applied.',
        fields: validation.fields,
        accepted: validation.accepted,
        rejected: validation.rejected,
        reviewId,
        missingFields: plan.missingFields,
        sources: summarizeSources(new Map(fixtureSources.map((source) => [source.url, source]))),
        job,
      });
    } catch (error) {
      const job = finishResearchJob(store, jobId, 'error', { attempts: 1, costCents: 0, error: String(error?.message || 'fixture failed').slice(0, 240) });
      return makeSummary({
        trackId: Number(trackId),
        jobId,
        lane: 'fixture',
        model: 'fixture-transcript',
        available: false,
        fixture: true,
        label: 'Research fixture failed; deterministic rules and official sources still run.',
        error: String(error?.message || 'fixture failed'),
        missingFields: plan.missingFields,
        job,
      });
    }
  }

  const laneRaw = String(options.lane || store.getSetting('researchLane', 'local') || 'local').trim().toLowerCase();
  const lane = laneRaw === 'off' ? 'none' : laneRaw;

  if (lane === 'none') {
    const jobId = startResearchJob(store, trackId, 'none', null);
    const error = 'No model lane selected. Research is unavailable.';
    const job = finishResearchJob(store, jobId, 'unavailable', { attempts: 0, costCents: 0, error });
    return makeSummary({
      trackId: Number(trackId),
      jobId,
      lane: 'none',
      available: false,
      label: 'Research unavailable: no model lane selected. Deterministic rules and official sources still run.',
      error,
      missingFields: plan.missingFields,
      job,
    });
  }

  if (lane === 'local') {
    const model = String(store.getSetting('researchModel', '') || '').trim();
    const jobId = startResearchJob(store, trackId, 'local', model || null);
    const status = await researchStatus(store, {
      timeoutMs: options.detectTimeoutMs ?? 1500,
      fetchImpl: options.fetchImpl,
    });
    if (!status.found || !status.modelFound) {
      const error = [status.error, status.hint].filter(Boolean).join(' ');
      const job = finishResearchJob(store, jobId, 'unavailable', { attempts: 0, costCents: 0, error: error.slice(0, 500) });
      return makeSummary({
        trackId: Number(trackId),
        jobId,
        lane: 'local',
        model: status.model || model || null,
        available: false,
        label: 'Research unavailable: local model lane is not ready. Deterministic rules and official sources still run.',
        error,
        missingFields: plan.missingFields,
        job,
      });
    }
    if (!isLoopbackEndpoint(status.endpoint)) {
      const error = 'Local lane only allows a loopback endpoint on this PC.';
      const job = finishResearchJob(store, jobId, 'unavailable', { attempts: 0, costCents: 0, error });
      return makeSummary({
        trackId: Number(trackId),
        jobId,
        lane: 'local',
        model: status.model,
        available: false,
        label: 'Research unavailable: local model lane is not ready. Deterministic rules and official sources still run.',
        error,
        missingFields: plan.missingFields,
        job,
      });
    }
    const byUrl = await gatherSources(store, plan, options, Array.isArray(options.sources) ? options.sources : []);
    const prompt = buildLocalPrompt(plan, [...byUrl.values()]);
    const result = await callModelWithRetry(store, jobId, {
      kind: status.kind === 'ollama' ? 'ollama' : 'openai',
      endpoint: status.endpoint,
      model: status.model,
      messages: prompt,
      fetchImpl: options.fetchImpl,
      timeoutMs: Number(options.modelTimeoutMs) || 15000,
    });
    if (!result.ok) {
      const error = `Local model call failed after ${result.attempts} attempts: ${result.error}`;
      const job = finishResearchJob(store, jobId, 'error', { attempts: result.attempts, costCents: 0, error });
      return makeSummary({
        trackId: Number(trackId),
        jobId,
        lane: 'local',
        model: status.model,
        available: false,
        label: 'Research unavailable: local model call failed. Deterministic rules and official sources still run.',
        error,
        missingFields: plan.missingFields,
        job,
      });
    }
    await fetchCitedSources(store, result.output, byUrl, options);
    const validation = validateResearchOutput(result.output, [...byUrl.values()], {
      allowedFields: plan.missingFields,
      officialValues: options.officialValues || {},
    });
    const reviewId = queueResearchReview(store, trackId, validation, { model: status.model, lane: 'local', fixture: false });
    const job = finishResearchJob(store, jobId, 'done', { attempts: result.attempts, costCents: 0, error: null });
    return makeSummary({
      trackId: Number(trackId),
      jobId,
      lane: 'local',
      model: status.model,
      available: true,
      fixture: false,
      label: 'Research fields are queued for review; nothing applied.',
      fields: validation.fields,
      accepted: validation.accepted,
      rejected: validation.rejected,
      reviewId,
      missingFields: plan.missingFields,
      sources: summarizeSources(byUrl),
      job,
    });
  }

  if (lane === 'cloud') {
    const cloudModel = String(store.getSetting('researchCloudModel', 'qwen/qwen3-8b') || 'qwen/qwen3-8b').trim();
    const jobId = startResearchJob(store, trackId, 'cloud', cloudModel || null);
    const cloudKey = String(store.getSetting('researchCloudKey', '') || process.env.OPENROUTER_API_KEY || '').trim();
    if (!cloudKey) {
      const error = 'Cloud lane is selected but no OpenRouter key is set.';
      const job = finishResearchJob(store, jobId, 'unavailable', { attempts: 0, costCents: 0, error });
      return makeSummary({
        trackId: Number(trackId),
        jobId,
        lane: 'cloud',
        model: cloudModel,
        available: false,
        label: 'Research unavailable: cloud lane needs an OpenRouter key. Deterministic rules and official sources still run.',
        error,
        missingFields: plan.missingFields,
        job,
      });
    }
    const messages = buildCloudMessages(plan);
    const estimate = estimateCloudCostCents({ system: messages.system, user: messages.user });
    const trackCap = Number(store.getSetting('researchTrackCapCents', '10')) || 0;
    const batchCap = Number(store.getSetting('researchBatchCapCents', '100')) || 0;
    const spent = options.batchSpentCents != null ? Number(options.batchSpentCents) || 0 : spentCloudTodayCents(store);
    if (estimate > trackCap) {
      const error = `cost_cap: estimated ${estimate} cents exceeds the per-track cap of ${trackCap} cents.`;
      const job = finishResearchJob(store, jobId, 'blocked', { attempts: 0, costCents: 0, error });
      return makeSummary({
        trackId: Number(trackId),
        jobId,
        lane: 'cloud',
        model: cloudModel,
        available: false,
        label: 'Research stopped: estimated cost exceeds the per-track cap. Nothing was sent.',
        error,
        estimatedCostCents: estimate,
        missingFields: plan.missingFields,
        job,
      }, { blocked: 'cost_cap_track' });
    }
    if (spent + estimate > batchCap) {
      const error = `cost_cap: estimated ${estimate} cents plus spent ${spent} cents exceeds the batch cap of ${batchCap} cents.`;
      const job = finishResearchJob(store, jobId, 'blocked', { attempts: 0, costCents: 0, error });
      return makeSummary({
        trackId: Number(trackId),
        jobId,
        lane: 'cloud',
        model: cloudModel,
        available: false,
        label: 'Research stopped: estimated cost exceeds the batch cap. Nothing was sent.',
        error,
        estimatedCostCents: estimate,
        missingFields: plan.missingFields,
        job,
      }, { blocked: 'cost_cap_batch' });
    }
    const cloudEndpoint = options.cloudEndpoint || store.getSetting('researchCloudEndpoint', 'https://openrouter.ai/api/v1') || 'https://openrouter.ai/api/v1';
    const result = await callModelWithRetry(store, jobId, {
      kind: 'openai',
      endpoint: cloudEndpoint,
      model: cloudModel,
      messages,
      apiKey: cloudKey,
      fetchImpl: options.fetchImpl,
      timeoutMs: Number(options.modelTimeoutMs) || 20000,
    });
    if (!result.ok) {
      const error = `Cloud model call failed after ${result.attempts} attempts: ${result.error}`;
      const job = finishResearchJob(store, jobId, 'error', { attempts: result.attempts, costCents: 0, error });
      return makeSummary({
        trackId: Number(trackId),
        jobId,
        lane: 'cloud',
        model: cloudModel,
        available: false,
        label: 'Research unavailable: cloud model call failed. Deterministic rules and official sources still run.',
        error,
        estimatedCostCents: estimate,
        missingFields: plan.missingFields,
        job,
      });
    }
    const actual = cloudActualCostCents(result.usage, `${messages.system}\n${messages.user}`);
    const byUrl = new Map();
    await fetchCitedSources(store, result.output, byUrl, options);
    const validation = validateResearchOutput(result.output, [...byUrl.values()], {
      allowedFields: plan.missingFields,
      officialValues: options.officialValues || {},
    });
    const reviewId = queueResearchReview(store, trackId, validation, { model: cloudModel, lane: 'cloud', fixture: false });
    const job = finishResearchJob(store, jobId, 'done', { attempts: result.attempts, costCents: actual, error: null });
    return makeSummary({
      trackId: Number(trackId),
      jobId,
      lane: 'cloud',
      model: cloudModel,
      available: true,
      fixture: false,
      label: 'Research fields are queued for review; nothing applied.',
      estimatedCostCents: estimate,
      actualCostCents: actual,
      fields: validation.fields,
      accepted: validation.accepted,
      rejected: validation.rejected,
      reviewId,
      missingFields: plan.missingFields,
      sources: summarizeSources(byUrl),
      job,
    });
  }

  const jobId = startResearchJob(store, trackId, lane, null);
  const error = `Unknown research lane: ${lane}.`;
  const job = finishResearchJob(store, jobId, 'unavailable', { attempts: 0, costCents: 0, error });
  return makeSummary({
    trackId: Number(trackId),
    jobId,
    lane,
    available: false,
    label: 'Research unavailable: lane is not configured. Deterministic rules and official sources still run.',
    error,
    missingFields: plan.missingFields,
    job,
  });
}

/**
 * Batch wrapper for cloud cost caps. Stops at the batch cap and returns a
 * partial report with the remaining tracks listed as skipped.
 */
export async function runResearchBatch(store, trackIds, options = {}) {
  const ids = (Array.isArray(trackIds) ? trackIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const results = [];
  let spent = options.batchSpentCents != null ? Number(options.batchSpentCents) || 0 : spentCloudTodayCents(store);
  let estimatedTotal = 0;
  let actualTotal = 0;
  let stopped = null;
  for (let i = 0; i < ids.length; i += 1) {
    const summary = await runResearch(store, ids[i], { ...options, batchSpentCents: spent });
    if (!summary) continue;
    results.push(summary);
    estimatedTotal += Number(summary.estimatedCostCents) || 0;
    actualTotal += Number(summary.actualCostCents) || 0;
    spent += Number(summary.actualCostCents) || 0;
    if (summary.blocked === 'cost_cap_batch') {
      stopped = { reason: 'cost_cap_batch', atTrackId: ids[i], skipped: ids.slice(i + 1) };
      break;
    }
  }
  return {
    total: ids.length,
    processed: results.length,
    stopped,
    estimatedCostCents: Math.round(estimatedTotal * 1000) / 1000,
    actualCostCents: Math.round(actualTotal * 1000) / 1000,
    results,
  };
}

export async function researchInfo(store, options = {}) {
  const status = await researchStatus(store, options);
  return {
    status,
    privacyLabel:
      status.lane === 'cloud'
        ? CLOUD_PRIVACY_LABEL
        : status.lane === 'none'
          ? 'No model lane selected. No track data leaves this PC for research.'
          : LOCAL_PRIVACY_LABEL,
    cloudPrivacyLabel: CLOUD_PRIVACY_LABEL,
    localPrivacyLabel: LOCAL_PRIVACY_LABEL,
    rates: CLOUD_RATES,
    recentJobs: listResearchJobs(store, 10),
    sourceCount: Number(store.db.prepare('SELECT COUNT(*) AS n FROM research_sources').get()?.n || 0),
  };
}
