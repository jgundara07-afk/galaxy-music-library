import type {
  BatchApplyResult,
  BatchPreview,
  DoctorReport,
  EnrichSummary,
  EnrichmentStatus,
  ExplainResponse,
  ResearchInfo,
  ResearchSummary,
  ListEditResponse,
  TrackMetadataExtra,
  EqActiveState,
  EqPreset,
  McpStatus,
  PlayerCommand,
  PlayerData,
  PlayerSession,
  ReplayGainMode,
  VaultNote,
  VaultReport,
  HistoryData,
  ImportRecord,
  ImportResult,
  InboxScanReport,
  InboxStatus,
  LibraryData,
  LyricsData,
  M3U8ImportResult,
  MetadataCandidate,
  MetadataReview,
  MetadataSavePayload,
  Playlist,
  SearchData,
  SearchAddResponse,
  SearchWishlistEntry,
  SearchWishlistResponse,
  SettingsData,
  TasteGraphData,
  DjQueueData,
  TasteFeedbackResponse,
  SmartViewsData,
  StatsData,
  StorageBudgetData,
  Track,
  TrackEditFields,
  TrackReplacementsData,
  UndoReplaceResult,
  UpgradeCheckResult,
  UpgradeQueueData,
  AssetReplacement,
  ReplaceAssetResult,
  UndoBatch,
  PlayerNowPlayingData,
  PlayerReport,
  YouTubePlaylistPreview,
  YouTubePlaylistJob,
} from './types';

export class ApiError extends Error {
  code: string;
  recovery: string;
  status: number;

  constructor(message: string, code = 'request_failed', recovery = 'Try again.', status = 500) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.recovery = recovery;
    this.status = status;
  }
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  rawBody?: BodyInit;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

async function parseError(response: Response): Promise<ApiError> {
  try {
    const payload = await response.json();
    const error = payload?.error;
    if (error?.message) {
      return new ApiError(error.message, error.code || 'request_failed', error.recovery || 'Try again.', response.status);
    }
  } catch {
    // fall through
  }
  if (response.status === 404) return new ApiError('That item could not be found.', 'not_found', 'Go back and try again.', 404);
  return new ApiError('Galaxy Music Library could not complete that request.', 'request_failed', 'Try again in a moment.', response.status);
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, rawBody, headers = {}, signal } = options;
  const init: RequestInit = { method, headers: { ...headers }, signal };
  if (rawBody !== undefined) {
    init.body = rawBody;
  } else if (body !== undefined) {
    init.headers = { ...init.headers, 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error;
    throw new ApiError(
      'Galaxy Music Library could not be reached on this PC.',
      'network',
      'Make sure the app is still running, then try again.',
      0,
    );
  }
  if (!response.ok) throw await parseError(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read that image.'));
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

export const api = {
  library: () => request<LibraryData>('/api/library'),
  searchAdd: (title: string, artist = '') => {
    const params = new URLSearchParams({ title, artist });
    return request<SearchAddResponse>(`/api/search/add?${params.toString()}`);
  },
  searchWishlist: () => request<SearchWishlistResponse>('/api/search/wishlist'),
  addToSearchWishlist: (payload: {
    title: string;
    artist: string;
    album?: string;
    year?: number | null;
    source: string;
    sourceUrl: string;
    rightsState: string;
    rightsEvidence?: string | null;
  }) =>
    request<{ entry: SearchWishlistEntry; alreadyAdded: boolean; count: number; downloadClaim: false; wishlistOnly: true }>('/api/search/wishlist', {
      method: 'POST',
      body: payload,
    }),
  search: (query: string, limit = 200) => {
    const params = new URLSearchParams({ q: query, limit: String(limit) });
    return request<SearchData>(`/api/search?${params.toString()}`);
  },
  smartViews: () => request<SmartViewsData>('/api/smart-views'),
  player: () => request<PlayerData>('/api/player'),
  updatePlayerSettings: (patch: { crossfadeSec?: number; replayGainMode?: ReplayGainMode }) =>
    request<{ crossfadeSec: number; replayGainMode: ReplayGainMode }>('/api/player/settings', { method: 'PUT', body: patch }),
  updateEqState: (eq: { presetName?: string; preampDb: number; bands: number[] }) =>
    request<EqActiveState>('/api/player/eq', { method: 'PUT', body: eq }),
  createEqPreset: (preset: { name: string; preampDb: number; bands: number[] }) =>
    request<{ preset: EqPreset; state: EqActiveState; presets: EqPreset[] }>('/api/player/eq/presets', { method: 'POST', body: preset }),
  deleteEqPreset: (presetId: number) => request<PlayerData>(`/api/player/eq/presets/${presetId}`, { method: 'DELETE' }),
  savePlayerSession: (session: Omit<PlayerSession, 'updatedAt'>) => request<PlayerSession>('/api/player/session', { method: 'PUT', body: session }),
  playerCommand: () => request<{ command: PlayerCommand | null }>('/api/player/command'),
  ackPlayerCommand: (payload: { id: string; ok: boolean; result?: unknown; error?: string }) =>
    request<{ ok: boolean }>('/api/player/command/ack', { method: 'POST', body: payload }),
  reportPlayer: (snapshot: Record<string, unknown>) => request<{ ok: boolean }>('/api/player/report', { method: 'POST', body: snapshot }),

  playerNowPlaying: () => request<PlayerNowPlayingData>('/api/player/now-playing'),
  sendPlayerCommand: (payload: Record<string, unknown>) =>
    request<{ ok: boolean; result: Record<string, unknown> }>('/api/player/command', { method: 'POST', body: payload }),
  expandYouTubePlaylist: (url: string) =>
    request<YouTubePlaylistPreview>('/api/youtube/playlists/expand', { method: 'POST', body: { url } }),
  startYouTubePlaylistImport: (payload: { url: string; selectedVideoIds: string[] }) =>
    request<{ job: YouTubePlaylistJob }>('/api/youtube/playlists/imports', { method: 'POST', body: payload }),
  latestYouTubePlaylistJob: () => request<{ job: YouTubePlaylistJob | null }>('/api/youtube/playlists/imports/latest'),
  youtubePlaylistJob: (id: string) => request<{ job: YouTubePlaylistJob }>(`/api/youtube/playlists/imports/${encodeURIComponent(id)}`),
  pauseYouTubePlaylistJob: (id: string) => request<{ job: YouTubePlaylistJob }>(`/api/youtube/playlists/imports/${encodeURIComponent(id)}/pause`, { method: 'POST', body: {} }),
  resumeYouTubePlaylistJob: (id: string) => request<{ job: YouTubePlaylistJob }>(`/api/youtube/playlists/imports/${encodeURIComponent(id)}/resume`, { method: 'POST', body: {} }),
  cancelYouTubePlaylistJob: (id: string) => request<{ job: YouTubePlaylistJob }>(`/api/youtube/playlists/imports/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: {} }),
  vaultGenerate: () => request<VaultReport>('/api/vault/generate', { method: 'POST', body: {} }),
  vaultSync: () => request<VaultReport>('/api/vault/sync', { method: 'POST', body: {} }),
  vaultNote: (trackId: number) => request<VaultNote>(`/api/vault/notes/${trackId}`),
  writeVaultNote: (trackId: number, markdown: string) =>
    request<{ trackId: number; path: string; relPath: string; changed: boolean; aiTags: string[]; aiNotes: string; backupPath: string | null }>(
      `/api/vault/notes/${trackId}`,
      { method: 'PUT', body: { markdown } },
    ),
  mcpStatus: () => request<McpStatus>('/api/mcp/status'),
  regenerateMcpToken: () => request<{ token: string }>('/api/mcp/token/regenerate', { method: 'POST', body: {} }),
  mergeMcpConfig: (client: 'claude' | 'cursor') =>
    request<{ path: string; backupPath: string | null; created: boolean; serverName: string; servers: string[] }>('/api/mcp/merge-config', {
      method: 'POST',
      body: { client },
    }),
  history: (days = 30, limit = 100) => request<HistoryData>(`/api/history?days=${days}&limit=${limit}`),
  trackLyrics: (trackId: number) => request<LyricsData>(`/api/tracks/${trackId}/lyrics`),
  resolveLyrics: (trackId: number, online = false) =>
    request<LyricsData>(`/api/tracks/${trackId}/lyrics/resolve`, { method: 'POST', body: { online } }),
  setLyricsOffset: (trackId: number, offsetMs: number) =>
    request<LyricsData>(`/api/tracks/${trackId}/lyrics/offset`, { method: 'POST', body: { offsetMs } }),
  stats: () => request<StatsData>('/api/stats'),
  tasteGraph: () => request<TasteGraphData>('/api/taste/graph'),
  tasteDj: (currentTrackId?: number | null) =>
    request<DjQueueData>(`/api/taste/dj${currentTrackId ? `?currentTrackId=${currentTrackId}` : ''}`),
  tasteFeedback: (body: { action: 'skip' | 'less_like'; trackId: number; currentTrackId?: number | null }) =>
    request<TasteFeedbackResponse>('/api/taste/feedback', { method: 'POST', body }),
  resetTasteFeedback: () => request<TasteFeedbackResponse>('/api/taste/feedback/reset', { method: 'POST', body: {} }),
  clearStats: () => request<{ cleared: number }>('/api/stats', { method: 'DELETE' }),
  settings: () => request<SettingsData>('/api/settings'),
  doctor: () => request<DoctorReport>('/api/doctor'),
  trackMetadataExtra: (trackId: number) => request<TrackMetadataExtra>(`/api/tracks/${trackId}/metadata-extra`),

  upgradeQueue: () => request<UpgradeQueueData>('/api/upgrade/queue'),
  storageBudget: () => request<StorageBudgetData>('/api/storage/budget'),
  trackReplacements: (trackId: number) => request<TrackReplacementsData>(`/api/tracks/${trackId}/quality/replacements`),
  checkReplace: (trackId: number, body: { sourceTrackId: number; acquisitionOrigin: string; acquisitionSource?: string; actor?: string }) =>
    request<UpgradeCheckResult>(`/api/tracks/${trackId}/quality/replace/check`, { method: 'POST', body }),
  replaceAsset: (trackId: number, body: { sourceTrackId: number; acquisitionOrigin: string; acquisitionSource?: string; actor?: string; note?: string }) =>
    request<ReplaceAssetResult>(`/api/tracks/${trackId}/quality/replace`, { method: 'POST', body }),
  undoReplace: (trackId: number, body: { actor?: string } = {}) =>
    request<UndoReplaceResult>(`/api/tracks/${trackId}/quality/replace/undo`, { method: 'POST', body }),
  async upgradeWishlistCsv(): Promise<{ blob: Blob; filename: string }> {
    let response: Response;
    try {
      response = await fetch('/api/upgrade/wishlist.csv');
    } catch {
      throw new ApiError('Galaxy Music Library could not be reached on this PC.', 'network', 'Make sure the app is still running, then try again.', 0);
    }
    if (!response.ok) throw await parseError(response);
    const disposition = response.headers.get('content-disposition') || '';
    const match = /filename="([^"]+)"/.exec(disposition);
    return { blob: await response.blob(), filename: match?.[1] || 'galaxy-upgrade-wishlist.csv' };
  },
  analyzeTrackQuality: (trackId: number) =>
    request<{ quality: NonNullable<TrackMetadataExtra['quality']>; extra: TrackMetadataExtra }>(`/api/tracks/${trackId}/quality/analyze`, { method: 'POST', body: {} }),
  explainTrack: (trackId: number) => request<ExplainResponse>(`/api/tracks/${trackId}/explain`),
  revertField: (trackId: number, field: string) => request<{ field: string; value: unknown; track: Track }>(`/api/tracks/${trackId}/provenance/revert`, { method: 'POST', body: { field } }),
  enrichTrack: (trackId: number) => request<EnrichSummary>(`/api/tracks/${trackId}/enrich`, { method: 'POST', body: {} }),
  researchStatus: () => request<ResearchInfo>('/api/research/status'),
  runResearch: (trackId: number, options: { fixture?: boolean } = {}) =>
    request<ResearchSummary>(`/api/tracks/${trackId}/research`, { method: 'POST', body: options.fixture ? { fixture: true } : {} }),
  runEnrichment: (body: { limit?: number; force?: boolean; trackIds?: number[] } = {}) =>
    request<{ batchId: string; total: number; processed: number; appliedFields: number; queuedFields: number; failed: number; status: EnrichmentStatus }>('/api/enrichment/run', { method: 'POST', body }),
  enrichmentStatus: () => request<EnrichmentStatus>('/api/enrichment/status'),
  saveCredit: (trackId: number, body: { creditId?: number; personName: string; role: string }) =>
    request<ListEditResponse>(`/api/tracks/${trackId}/credits`, { method: 'POST', body }),
  deleteCredit: (trackId: number, creditId: number) => request<ListEditResponse>(`/api/tracks/${trackId}/credits/${creditId}`, { method: 'DELETE', body: {} }),
  saveSample: (trackId: number, body: { sampleId?: number; sampledTitle: string; sampledArtist: string; sampledYear: number | null }) =>
    request<ListEditResponse>(`/api/tracks/${trackId}/samples`, { method: 'POST', body }),
  deleteSample: (trackId: number, sampleId: number) => request<ListEditResponse>(`/api/tracks/${trackId}/samples/${sampleId}`, { method: 'DELETE', body: {} }),
  updateSettings: (patch: {
    convertToMp3?: boolean;
    inboxDir?: string;
    inboxWatcher?: boolean;
    autoFixThreshold?: number;
    vaultDir?: string;
    vaultWatcher?: boolean;
    mcpWriteEnabled?: boolean;
    mcpPlaybackEnabled?: boolean;
    researchLane?: 'local' | 'cloud' | 'none';
    researchEndpoint?: string;
    researchModel?: string;
    researchCloudModel?: string;
    researchCloudKey?: string;
    researchCloudKeyClear?: boolean;
    researchTrackCapCents?: number;
    researchBatchCapCents?: number;
    storageBudgetGb?: number;
  }) =>
    request<SettingsData>('/api/settings', { method: 'PATCH', body: patch }),
  moveLibraryFolder: (path: string) =>
    request<SettingsData & { moved: number }>('/api/settings/library-folder', { method: 'POST', body: { path } }),
  openFolder: (target: 'library' | 'data') =>
    request<{ opened: boolean; path: string }>('/api/system/open-folder', { method: 'POST', body: { target } }),

  async backup(): Promise<{ blob: Blob; filename: string }> {
    let response: Response;
    try {
      response = await fetch('/api/backup');
    } catch {
      throw new ApiError('Galaxy Music Library could not be reached on this PC.', 'network', 'Make sure the app is still running, then try again.', 0);
    }
    if (!response.ok) throw await parseError(response);
    const disposition = response.headers.get('content-disposition') || '';
    const match = /filename="([^"]+)"/.exec(disposition);
    return { blob: await response.blob(), filename: match?.[1] || 'galaxy-music-backup.json' };
  },

  createImport: (sourceType: 'local' | 'youtube' | 'mixed', total: number) =>
    request<ImportRecord>('/api/imports', { method: 'POST', body: { sourceType, total } }),
  importFile: (importId: string, file: File, signal?: AbortSignal) =>
    request<ImportResult>(`/api/imports/${encodeURIComponent(importId)}/files?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      rawBody: file,
      headers: { 'Content-Type': 'application/octet-stream' },
      signal,
    }),
  importLink: (importId: string, url: string, confirmed: boolean) =>
    request<ImportResult>(`/api/imports/${encodeURIComponent(importId)}/link`, { method: 'POST', body: { url, confirmed } }),
  finishImport: (importId: string, options: { cancelled?: boolean } = {}) =>
    request<ImportRecord>(`/api/imports/${encodeURIComponent(importId)}/finish`, { method: 'POST', body: options }),

  updateTrackMetadata: (trackId: number, payload: MetadataSavePayload) =>
    request<{ track: Track }>(`/api/tracks/${trackId}/metadata`, { method: 'PATCH', body: payload }),
  setLiked: (trackId: number, liked: boolean) => request<{ track: Track }>(`/api/tracks/${trackId}/like`, { method: 'PATCH', body: { liked } }),

  reviews: (status: 'pending' | 'accepted' | 'rejected' | 'all' = 'pending') => request<{ reviews: MetadataReview[] }>(`/api/reviews?status=${status}`),
  acceptReview: (reviewId: number, fields?: TrackEditFields) =>
    request<{ review: MetadataReview; changed: boolean; track?: Track }>(`/api/reviews/${reviewId}/accept`, { method: 'POST', body: fields ? { fields } : {} }),
  rejectReview: (reviewId: number) => request<{ review: MetadataReview }>(`/api/reviews/${reviewId}/reject`, { method: 'POST', body: {} }),
  acceptReviewsAbove: (threshold: number) =>
    request<{ threshold: number; accepted: number; failed: Array<{ reviewId: number; trackId: number; error: string }> }>('/api/reviews/accept-above', {
      method: 'POST',
      body: { threshold },
    }),

  batchPreview: (trackIds: number[], changes: TrackEditFields) => request<BatchPreview>('/api/metadata/batch/preview', { method: 'POST', body: { trackIds, changes } }),
  batchApply: (trackIds: number[], changes: TrackEditFields) => request<BatchApplyResult>('/api/metadata/batch/apply', { method: 'POST', body: { trackIds, changes } }),
  rollbackBatch: (batchId: string, trackId?: number) =>
    request<{ batchId: string; rolledBack: number; failed: Array<{ trackId: number; error: string }> }>(`/api/metadata/batches/${encodeURIComponent(batchId)}/rollback`, {
      method: 'POST',
      body: trackId === undefined ? {} : { trackId },
    }),
  batches: () => request<{ batches: UndoBatch[] }>('/api/metadata/batches'),

  inboxStatus: () => request<InboxStatus>('/api/inbox/status'),
  inboxScan: (dryRun = false) => request<InboxScanReport>('/api/inbox/scan', { method: 'POST', body: { dryRun } }),
  metadataSuggestions: (trackId: number, fields: { title: string; artist: string; album: string }) => {
    const params = new URLSearchParams({ title: fields.title, artist: fields.artist, album: fields.album });
    return request<{ candidates: MetadataCandidate[] }>(`/api/tracks/${trackId}/metadata/suggestions?${params.toString()}`);
  },
  fetchCandidateCover: (url: string) =>
    request<{ dataBase64: string; mime: string }>('/api/metadata/cover', { method: 'POST', body: { url } }),
  deleteTrack: (trackId: number) => request<{ removed: boolean; id: number }>(`/api/tracks/${trackId}`, { method: 'DELETE' }),

  createPlaylist: (name: string, description = '') => request<Playlist>('/api/playlists', { method: 'POST', body: { name, description } }),
  updatePlaylist: (id: number, payload: { name?: string; description?: string }) =>
    request<Playlist>(`/api/playlists/${id}`, { method: 'PATCH', body: payload }),
  deletePlaylist: (id: number) => request<{ deleted: boolean; id: number }>(`/api/playlists/${id}`, { method: 'DELETE' }),
  addToPlaylist: (playlistId: number, trackId: number) =>
    request<{ added: boolean; playlist: Playlist }>(`/api/playlists/${playlistId}/tracks`, { method: 'POST', body: { trackId } }),
  removeFromPlaylist: (playlistId: number, trackId: number) =>
    request<{ removed: boolean; playlist: Playlist }>(`/api/playlists/${playlistId}/tracks/${trackId}`, { method: 'DELETE' }),
  movePlaylistTrack: (playlistId: number, trackId: number, direction: 'up' | 'down') =>
    request<{ moved: boolean; playlist: Playlist }>(`/api/playlists/${playlistId}/tracks/${trackId}/move`, {
      method: 'PATCH',
      body: { direction },
    }),

  async exportPlaylistM3u8(playlistId: number): Promise<{ blob: Blob; filename: string }> {
    let response: Response;
    try {
      response = await fetch(`/api/playlists/${playlistId}/export.m3u8`);
    } catch {
      throw new ApiError('Galaxy Music Library could not be reached on this PC.', 'network', 'Make sure the app is still running, then try again.', 0);
    }
    if (!response.ok) throw await parseError(response);
    const disposition = response.headers.get('content-disposition') || '';
    const star = /filename\*=UTF-8''([^;]+)/.exec(disposition);
    const plain = /filename="([^"]+)"/.exec(disposition);
    let filename = plain?.[1] || 'playlist.m3u8';
    if (star?.[1]) {
      try {
        filename = decodeURIComponent(star[1]);
      } catch {
        // keep the ASCII name
      }
    }
    return { blob: await response.blob(), filename };
  },
  importPlaylistM3u8: (content: string, name = '') =>
    request<M3U8ImportResult>('/api/playlists/import-m3u8', { method: 'POST', body: { content, name } }),

  readImageFile: fileToBase64,
};

export function postPlay(
  payload: { sessionId: string; trackId: number; msPlayedDelta: number; completed: boolean },
  keepalive = false,
): Promise<Response> {
  return fetch('/api/plays', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    keepalive,
  });
}
