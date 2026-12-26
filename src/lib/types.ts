export interface Track {
  id: number;
  title: string;
  artistId: number;
  artist: string;
  albumId: number | null;
  album: string | null;
  albumArtist: string;
  liked: boolean;
  thumbUrl: string | null;
  trackNumber: number | null;
  discNumber: number | null;
  year: number | null;
  genre: string | null;
  durationMs: number;
  format: string;
  bitrate: number | null;
  sampleRate: number | null;
  sizeBytes: number;
  coverUrl: string | null;
  metadataConfidence: number;
  needsReview: boolean;
  sourceType: 'local' | 'youtube';
  sourceUrl: string | null;
  originalName: string | null;
  addedAt: string;
  updatedAt: string;
  streamUrl: string;
  replayGainTrackDb?: number | null;
  replayGainAlbumDb?: number | null;
  replayGainSource?: string | null;
  qualityLabel?: string;
}

export interface EqPreset {
  id: number;
  name: string;
  preampDb: number;
  bands: number[];
  isBuiltin: boolean;
  updatedAt?: string;
}

export interface EqActiveState {
  presetName: string;
  preampDb: number;
  bands: number[];
  limiter: boolean;
}

export type ReplayGainMode = 'off' | 'track' | 'album';

export interface PlayerSession {
  queue: number[];
  queueIndex: number;
  currentTrackId: number | null;
  positionMs: number;
  shuffle: boolean;
  repeatMode: 'off' | 'all' | 'one';
  volume: number;
  muted: boolean;
  contextLabel: string;
  updatedAt?: string;
}

export interface PlayerData {
  eq: EqActiveState & { presets: EqPreset[] };
  crossfadeSec: number;
  replayGainMode: ReplayGainMode;
  session?: PlayerSession | null;
}

export interface PlayerCommand {
  id: string;
  type: 'control_playback' | 'set_equalizer';
  action?: string;
  trackId?: number;
  queueTrackIds?: number[];
  seekSeconds?: number;
  volume?: number;
  liked?: boolean;
  presetName?: string;
  preampDb?: number;
  bands?: number[];
}

export interface VaultReport {
  generatedAt?: string;
  syncedAt?: string;
  vaultDir?: string;
  tracks?: number;
  scanned?: number;
  written?: number;
  unchanged: number;
  applied?: number;
  rejected?: number;
  backedUp?: number;
  orphans: string[];
  orphanCount: number;
  items?: Array<{ path: string; trackId?: number; reason?: string; detail?: string; applied?: string[] }>;
}

export interface McpAuditEntry {
  id: number;
  at: string;
  transport: string;
  tool: string;
  permission: string;
  argsSummary: string;
  result: string;
  status: string;
  durationMs: number;
}

export interface McpStatus {
  vaultDir: string;
  binaryPath: string;
  nodePath: string;
  http: { running: boolean; host: string; port: number | null; url: string | null; error: string | null };
  token: string;
  writeEnabled: boolean;
  playbackEnabled: boolean;
  vaultWatcher: boolean;
  vault: { vaultDir: string; tracks: number; notes: number; orphans: number };
  snippets: { claude: string; cursor: string; codex: string; chatgpt: string };
  audit: McpAuditEntry[];
}

export interface VaultNote {
  trackId: number;
  path: string;
  relPath: string;
  generated: boolean;
  markdown: string;
}

export interface Album {
  id: number;
  title: string;
  artistId: number;
  artist: string;
  year: number | null;
  coverUrl: string | null;
  trackCount: number;
  totalDurationMs: number;
  addedAt: string;
}

export interface Artist {
  id: number;
  name: string;
  trackCount: number;
}

export interface Playlist {
  id: number;
  name: string;
  description: string;
  trackIds: number[];
  createdAt: string;
  updatedAt: string;
}

export interface LibraryData {
  tracks: Track[];
  albums: Album[];
  artists: Artist[];
  playlists: Playlist[];
}

export interface SettingsData {
  libraryDir: string;
  dataDir: string;
  databasePath: string;
  coversDir: string;
  convertToMp3: boolean;
  autoFixThreshold: number;
  inboxDir: string;
  inboxWatcher: boolean;
  vaultDir: string;
  vaultWatcher: boolean;
  mcpWriteEnabled: boolean;
  mcpPlaybackEnabled: boolean;
  researchLane: 'local' | 'cloud' | 'none';
  researchEndpoint: string;
  researchModel: string;
  researchCloudModel: string;
  researchCloudKeySet: boolean;
  researchTrackCapCents: number;
  researchBatchCapCents: number;
  storageBudgetGb?: number;
  schemaVersion: number;
  version: string;
}

export interface TrackEditFields {
  title?: string;
  artist?: string;
  album?: string | null;
  albumArtist?: string | null;
  trackNumber?: number | null;
  discNumber?: number | null;
  year?: number | null;
  genre?: string | null;
}

export interface ReviewCandidateSummary {
  note?: string;
  title?: string;
  artist?: string;
  album?: string;
  year?: number | null;
  score?: number;
  source?: string;
  field?: string;
  value?: unknown;
  sourceType?: string;
  url?: string | null;
  quote?: string | null;
  evidenceTier?: string;
  tier?: string;
  confidence?: number | null;
  retrievedAt?: string | null;
  fixture?: boolean;
  model?: string | null;
  sourceName?: string;
  rejected?: boolean;
  reason?: string;
}

export interface MetadataReview {
  id: number;
  trackId: number;
  importId: string | null;
  kind: 'import' | 'duplicate' | 'edit' | 'enrichment' | 'enrichment-date-conflict' | 'research';
  confidence: number;
  current: TrackEditFields;
  candidate: TrackEditFields;
  candidates: ReviewCandidateSummary[];
  status: 'pending' | 'accepted' | 'rejected';
  createdAt: string;
  resolvedAt: string | null;
  applied: TrackEditFields | null;
}

export interface BatchDiff {
  field: string;
  from: string | number | null;
  to: string | number | null;
}

export interface BatchPreview {
  changes: TrackEditFields;
  requested: number;
  affected: number;
  unchanged: number;
  missing: number[];
  tracks: Array<{ trackId: number; title: string; artist: string; current: TrackEditFields; diff: BatchDiff[]; changed: boolean }>;
}

export interface BatchApplyResult {
  batchId: string;
  changes: TrackEditFields;
  applied: number;
  failed: Array<{ trackId: number; title: string; error: { code: string; message: string } }>;
  results: Array<{ trackId: number; ok: boolean; changed?: boolean; title: string }>;
  unaffected: number;
  missing: number[];
}

export interface UndoBatch {
  batchId: string;
  createdAt: string;
  source: string;
  total: number;
  applied: number;
  reverted: number;
  trackIds: number[];
}

export interface InboxScanItem {
  file: string;
  originalPath: string;
  status: 'imported' | 'duplicate' | 'failed' | 'skipped' | 'would_import' | 'would_import_review';
  title?: string;
  artist?: string;
  album?: string | null;
  albumArtist?: string;
  confidence?: number;
  needsReview?: boolean;
  autoApplied?: boolean;
  reasons?: string[];
  trackId?: number;
  reason?: string;
  message?: string;
  recovery?: string;
}

export interface InboxScanReport {
  folder: string;
  dryRun: boolean;
  scannedAt: string;
  total: number;
  copied: number;
  duplicates: number;
  needsReview: number;
  failed: number;
  skipped: number;
  items: InboxScanItem[];
}

export interface InboxStatus {
  enabled: boolean;
  active: boolean;
  folder: string;
  lastScanAt: string | null;
  lastError: string | null;
  lastSummary: { total: number; copied: number; duplicates: number; needsReview: number; failed: number; skipped: number } | null;
  watchedFolders: Array<{ id: number; path: string; kind: string; enabled: boolean; createdAt: string; lastScanAt: string | null }>;
  ignoredFolders: string[];
}

export interface DoctorTool {
  path: string;
  found: boolean;
  version: string | null;
}

export interface DoctorOptionalTool extends DoctorTool {
  hint: string | null;
}

export interface DoctorResearch {
  lane: string;
  endpoint: string;
  found: boolean;
  kind?: string | null;
  loopback?: boolean;
  models: string[];
  model: string;
  modelFound: boolean;
  error: string | null;
  hint: string | null;
  degraded: boolean;
}

export interface ResearchJob {
  id: number;
  trackId: number | null;
  kind: string;
  status: string;
  attempts: number;
  costCents: number;
  model: string | null;
  lane: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

export interface ResearchInfo {
  status: DoctorResearch;
  privacyLabel: string;
  cloudPrivacyLabel: string;
  localPrivacyLabel: string;
  rates?: unknown;
  recentJobs: ResearchJob[];
  sourceCount: number;
}

export interface ResearchSummary {
  trackId: number;
  jobId: number;
  lane: string;
  model: string | null;
  available: boolean;
  fixture: boolean;
  label: string;
  error: string | null;
  estimatedCostCents: number;
  actualCostCents: number;
  fields: Record<string, unknown>;
  accepted: string[];
  rejected: Array<{ field?: string | null; reason?: string; value?: unknown; url?: string | null }>;
  reviewId: number | null;
  queued: number[];
  applied: string[];
  missingFields: string[];
  sources: unknown[];
  job: ResearchJob | null;
  blocked?: string;
}

export interface DoctorReport {
  ok: boolean;
  app: string;
  version: string;
  generatedAt: string;
  node: string;
  offline: boolean;
  schemaVersion?: number | null;
  convertToMp3: boolean;
  database: { path: string; exists: boolean; journalMode: string | null; busyTimeout: number | null };
  folders: Record<string, { path: string; exists: boolean }>;
  tools: { ffmpeg: DoctorTool; ffprobe: DoctorTool; ytDlp: DoctorTool };
  fpcalc?: DoctorOptionalTool;
  research?: DoctorResearch;
  acoustid?: { configured: boolean; source: string | null; hint: string | null };
  miniPlayer?: { routePreview: string; nativeShell: string; fallbackLabel: string };
  modes?: string[];
  mcp: { stdio: string; http: string; writeEnabled?: boolean; playbackEnabled?: boolean };
}

export interface TrackMetadataExtra {
  trackId: number;
  identity: {
    recordingId: string | null;
    musicbrainzRecordingId: string | null;
    musicbrainzReleaseId: string | null;
    isrc: string | null;
    acoustid: string | null;
    chromaprintFingerprint: string | null;
    versionType: string;
    releaseStatus: string;
    era: string | null;
    explicit: boolean | null;
    language: string | null;
    subgenre: string | null;
    moodTags: string[];
  };
  enrichment: { status: string; score: number; lastEnrichedAt: string | null; error: string | null };
  displayYear: number | null;
  dates: { recorded: string | null; leaked: string | null; released: string | null; uploaded: string | null };
  musical: { bpm: number | null; key: string | null; energy: number | null; danceability: number | null; valence: number | null; loudnessLufs: number | null };
  credits: Array<{ id: number; personName: string | null; personKey: string | null; personMbid: string | null; role: string; source: string | null; confidence: number | null; provenanceId: number | null }>;
  samples: Array<{ id: number; sampledTitle: string | null; sampledArtist: string | null; sampledYear: number | null; source: string | null; confidence: number | null; provenanceId: number | null }>;
  versions: Array<{ id: number; relatedTrackId: number; relatedTitle: string; relatedArtist: string; relation: string; confidence: number | null; source: string | null }>;
  quality: {
    codec: string | null;
    container: string | null;
    bitDepth: number | null;
    sampleRate: number | null;
    bitrate: number | null;
    encoder: string | null;
    sourceCeiling: string;
    acquisitionSource: string | null;
    transformations: string[];
    qualityLabel: string;
    spectralCutoffHz: number | null;
    spectralShelfDbPerKhz: number | null;
    spectralConfidence: string | null;
    spectrogramFile: string | null;
    analyzedAt: string | null;
    qualityNotes: string | null;
  } | null;
  provenance: Array<{ id: number; field: string; valueJson: string | null; sourceType: string; sourceName: string | null; sourceUrl: string | null; evidenceTier: string; confidence: number | null; quote: string | null; retrievedAt: string | null; applied: boolean; supersededBy: number | null; jobId: number | null; note: string | null }>;
  jobs: Array<{ id: number; kind: string; status: string; attempts: number; costCents: number; model: string | null; lane: string | null; startedAt: string | null; finishedAt: string | null; error: string | null }>;
  completeness?: {
    score: number;
    sections: Record<string, { score: number; max: number }>;
    missing: string[];
  };
}

export interface ExplainRejected {
  id: number;
  value: unknown;
  sourceType: string;
  sourceName: string | null;
  tier: string | null;
  confidence: number | null;
  quote: string | null;
  note: string | null;
  retrievedAt: string | null;
}

export interface ExplainReverted extends ExplainRejected {
  sourceUrl: string | null;
  model: string | null;
  fixture: boolean;
}

export interface ExplainField {
  field: string;
  value: unknown;
  tier: string | null;
  sourceType: string | null;
  sourceName: string | null;
  sourceUrl: string | null;
  quote: string | null;
  retrievedAt: string | null;
  confidence: number | null;
  note: string | null;
  model?: string | null;
  fixture?: boolean;
  canRevert: boolean;
  history: Array<{ id: number; value: unknown; sourceType: string; sourceName: string | null; tier: string; confidence: number | null; retrievedAt: string | null }>;
  rejected: ExplainRejected[];
  reverted?: ExplainReverted[];
}

export interface ExplainResponse {
  trackId: number;
  fields: ExplainField[];
  completeness: TrackMetadataExtra['completeness'];
}

export interface EnrichSummary {
  trackId: number;
  jobId: number;
  applied: string[];
  queued: string[];
  rejected: number;
  offline?: boolean;
  degraded?: boolean;
  error?: string;
  track?: Track;
}

export interface LivePassInfo {
  kind?: string;
  date: string | null;
  trackCount: number | null;
  endpoints: string[];
  outcome: string | null;
  errors: string[];
  liveMatches?: number;
  reportPath: string;
}

export interface EnrichmentStatus {
  statusCounts: Record<string, number>;
  pendingReviews: number;
  recentJobs: Array<{ id: number; trackId: number | null; kind: string; status: string; attempts: number; costCents: number; model: string | null; lane: string | null; startedAt: string | null; finishedAt: string | null; error: string | null }>;
  lastError: string | null;
  offline?: boolean;
  officialOffline?: boolean;
  label?: string | null;
  livePass?: LivePassInfo | null;
}

export interface ListEditResponse {
  field: 'credits' | 'samples';
  value: unknown;
  provenanceId: number;
  track: Track;
  extra: TrackMetadataExtra;
  explain: ExplainResponse;
  completeness: TrackMetadataExtra['completeness'];
}

export interface ImportRecord {
  id: string;
  sourceType: string;
  status: 'running' | 'completed' | 'partial' | 'failed' | 'cancelled' | 'interrupted';
  total: number;
  processed: number;
  imported: number;
  duplicates: number;
  failed: number;
  needsReview: number;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
}

export interface ImportErrorInfo {
  code: string;
  message: string;
  recovery: string;
  detail?: string;
}

export interface ImportResult {
  status: 'imported' | 'duplicate' | 'failed';
  track?: Track;
  existingTrack?: Track;
  originalName?: string;
  autoFixed?: boolean;
  confidence?: number;
  sourceUrl?: string;
  error?: ImportErrorInfo;
}

export interface MetadataCandidate {
  recordingId: string | null;
  title: string;
  artist: string;
  album: string;
  year: number | null;
  releaseGroupId: string | null;
  coverUrl: string | null;
  score: number;
  source: string;
}

export interface TopTrackStat {
  trackId: number;
  title: string;
  artist: string;
  album: string | null;
  coverUrl: string | null;
  plays: number;
  msPlayed: number;
}

export interface TopArtistStat {
  artist: string;
  plays: number;
  msPlayed: number;
}

export interface TopAlbumStat {
  album: string;
  artist: string;
  plays: number;
  msPlayed: number;
}

export interface StatsData {
  summary: {
    totalPlays: number;
    listeningMs: number;
    uniqueTracks: number;
    topArtist: string | null;
    libraryTracks: number;
    libraryMs: number;
    likedTracks: number;
    losslessTracks: number;
    unplayedTracks: number;
    needsReviewTracks: number;
  };
  topTracks: TopTrackStat[];
  topArtists: TopArtistStat[];
  topAlbums: TopAlbumStat[];
  daily: Array<{ date: string; plays: number }>;
  daily30: Array<{ date: string; plays: number }>;
  recent: Array<{ trackId: number; title: string; artist: string; playedAt: string; msPlayed: number }>;
}

export interface SearchSnippet {
  fields: string[];
  lyricsSnippet: string | null;
}

export interface SearchData {
  query: string;
  match: string;
  tookMs: number;
  total: number;
  tracks: Track[];
  trackTotal: number;
  snippets: Record<string, SearchSnippet>;
  albums: Album[];
  artists: Artist[];
  playlists: Playlist[];
}

export interface SmartView {
  key: string;
  label: string;
  description: string;
  count: number;
  trackIds: number[];
}

export interface SmartViewsData {
  views: SmartView[];
}

export interface LyricLine {
  timeMs: number;
  text: string;
}

export interface LyricsData {
  trackId: number;
  plain: string | null;
  synced: LyricLine[];
  source: string | null;
  offsetMs: number;
  hasLyrics: boolean;
  onlineBlocked?: boolean;
  message?: string;
}

export interface M3U8Missing {
  path: string;
  title: string | null;
  reason: string;
}

export interface M3U8ImportResult {
  playlist: Playlist;
  imported: number;
  total: number;
  missing: M3U8Missing[];
}

export interface HistoryEntry {
  sessionId: string;
  trackId: number;
  title: string;
  artist: string;
  album: string | null;
  startedAt: string;
  msPlayed: number;
  completed: boolean;
  counted: boolean;
}

export interface HistoryData {
  days: number;
  limit: number;
  plays: HistoryEntry[];
}

export interface MetadataSavePayload {
  title: string;
  artist: string;
  album: string;
  trackNumber: number | null;
  year: number | null;
  genre: string | null;
  cover?: { dataBase64: string; mime: string };
  removeCover?: boolean;
}

export type TrackFilter = 'all' | 'review' | 'local' | 'links';
export type TrackSort = 'recent' | 'title' | 'artist' | 'album' | 'duration' | 'plays';


export interface UpgradeCandidate {
  trackId: number;
  title: string;
  artist: string;
  album: string | null;
  durationMs: number;
  format: string;
  sizeBytes: number;
  liked: boolean;
  plays: number;
  playlistCount: number;
  qualityLabel: string;
  labelText: string;
  sourceCeiling: string;
  acquisitionSource: string | null;
  isrc: string | null;
  musicbrainzRecordingId: string | null;
  versionType: string;
  score: number;
  reasons: string[];
  rank: number;
}

export interface UpgradeWishlistRow {
  title: string;
  artist: string;
  isrc: string;
  musicbrainzRecordingId: string;
  qualityLabel: string;
  plays: number;
  liked: boolean;
  purchaseFrom: string[];
  reasons: string;
}

export interface UpgradeQueueData {
  generatedAt: string;
  archiveDir: string;
  candidates: UpgradeCandidate[];
  summary: {
    totalTracks: number;
    candidates: number;
    verifiedLossless: number;
    byLabel: Record<string, number>;
    withPlays: number;
    liked: number;
    suspectOrLossyCeiling: number;
  };
  wishlist: {
    generatedAt: string;
    columns: string[];
    purchaseFrom: string[];
    note: string;
    rows: UpgradeWishlistRow[];
  };
}

export interface StorageBudgetData {
  generatedAt: string;
  tracks: number;
  bytes: number;
  gb: number;
  byLabel: Array<{ label: string; labelText: string; tracks: number; bytes: number; gb: number }>;
  archive: { dir: string; files: number; bytes: number; gb: number };
  budgetGb: number;
  budgetExceeded: boolean;
  budgetWarning: string;
  projections: {
    minutesPerTrack: number;
    flac1000: { tracks: number; minutesPerTrack: number; gbMin: number; gbMax: number; note: string };
    mp3_320_1000: { tracks: number; minutesPerTrack: number; bitrateKbps: number; gb: number; note: string };
    queue: {
      candidates: number;
      tracks: number;
      durationMs: number;
      currentGb: number;
      flacGbMin: number;
      flacGbMax: number;
      increaseGbMin: number;
      increaseGbMax: number;
      note: string;
    };
  };
}

export interface ReplacementAuditRow {
  id: number;
  trackId: number | null;
  replacementId: number | null;
  action: string;
  actor: string;
  detail: string | null;
  createdAt: string;
}

export interface AssetReplacement {
  id: number;
  trackId: number;
  state: 'completed' | 'failed' | 'undone';
  actor: string;
  sourceTrackId: number | null;
  sourceTitle: string | null;
  reason: string | null;
  oldFileHash: string;
  oldFormat: string | null;
  oldSizeBytes: number | null;
  archivePath: string;
  newFileHash: string;
  newFormat: string | null;
  newSizeBytes: number | null;
  newArchivePath: string | null;
  createdAt: string;
  undoneAt: string | null;
  canUndo: boolean;
}

export interface TrackReplacementsData {
  archiveDir: string;
  replacements: AssetReplacement[];
  audit: ReplacementAuditRow[];
}

export interface UpgradeCheckResult {
  ok: boolean;
  blocked: boolean;
  reasonCode: string;
  reason: string;
  target: { trackId: number; title: string; artist: string; qualityLabel: string; labelText: string; format: string; durationMs: number };
  source: { trackId: number; title: string; artist: string; format: string; durationMs: number };
  fingerprint: { ok: boolean; method?: string; similarity?: number | null; spectralSimilarity?: number | null; envelopeSimilarity?: number | null; error?: string } | null;
  durationDeltaMs: number | null;
  metadata: Record<string, unknown> | null;
  version: { mismatch: boolean; relation?: string; targetSignature?: string[]; sourceSignature?: string[] } | null;
  versionLinked: boolean;
  sourceQuality: { qualityLabel: string; labelText: string; codec: string | null; container: string | null; sourceCeiling: string; spectralConfidence: string | null; evidence?: unknown } | null;
}

export interface ReplaceAssetResult {
  ok: boolean;
  blocked?: boolean;
  replacement: AssetReplacement;
  track: Track;
  quality: NonNullable<TrackMetadataExtra['quality']>;
  archivePath: string;
  archiveDir: string;
  audit: ReplacementAuditRow[];
}

export interface UndoReplaceResult {
  ok: boolean;
  track: Track;
  quality: NonNullable<TrackMetadataExtra['quality']>;
  replacement: AssetReplacement | null;
  restoredArchivePath: string;
  audit: ReplacementAuditRow[];
}

export type SearchRightsState = 'confirmed_free' | 'unknown' | 'blocked';

export interface SearchAddResult {
  key: string;
  recordingId: string | null;
  title: string;
  artist: string;
  album: string;
  year: number | null;
  source: string;
  sourceUrl: string;
  rightsState: SearchRightsState;
  rightsLabel: string;
  rightsNote: string;
  rightsEvidence: string | null;
  canAdd: boolean;
  blockedForAdd: boolean;
  duplicate: boolean;
  duplicateTrackId: number | null;
  duplicateLabel: string | null;
}

export interface SearchAddResponse {
  query: { title: string; artist: string };
  source: string;
  results: SearchAddResult[];
  state: 'ok' | 'empty' | 'no_network';
  cached: boolean;
  network: boolean;
  offline: boolean;
  fixture: boolean;
  message: string | null;
}

export interface SearchWishlistEntry {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  year: number | null;
  source: string;
  sourceUrl: string;
  rightsState: SearchRightsState;
  rightsLabel: string;
  rightsNote: string;
  rightsEvidence: string | null;
  downloadClaim: false;
  wishlistOnly: true;
  addedAt: string;
}

export interface SearchWishlistResponse {
  entries: SearchWishlistEntry[];
  count: number;
  downloadClaim: false;
  wishlistOnly: true;
}


export interface TasteArtistStat {
  artist: string;
  sessions: number;
  countedPlays: number;
  completed: number;
  skipped: number;
  msPlayed: number;
  finishRate: number;
  finishPercent: number;
}

export interface TasteGenreStat {
  genre: string;
  sessions: number;
  countedPlays: number;
  completed: number;
  skipped: number;
  msPlayed: number;
  finishRate: number;
  finishPercent: number;
}

export interface TasteTrackStat {
  trackId: number;
  title: string;
  artist: string;
  album: string | null;
  genre: string | null;
  sessions: number;
  countedPlays: number;
  completed: number;
  skipped: number;
  msPlayed: number;
  lastPlayedAt: string;
  completionRate: number;
  completionPercent: number;
}

export interface TasteRecentPlay {
  sessionId: string;
  trackId: number;
  title: string;
  artist: string;
  playedAt: string;
  msPlayed: number;
  counted: boolean;
  completed: boolean;
  skipped: boolean;
}

export interface TasteFeedbackSummary {
  skippedTrackIds: number[];
  lessLikeTrackIds: number[];
  lessLikeArtists: string[];
  lessLikeGenres: string[];
  counts: {
    skipped: number;
    lessLikeTracks: number;
    lessLikeArtists: number;
    lessLikeGenres: number;
  };
}

export interface TasteGraphData {
  enoughData: boolean;
  minPlays: number;
  message: string | null;
  localOnly: true;
  network: false;
  model: false;
  machineLearning: false;
  summary: {
    sessionCount: number;
    countedPlays: number;
    completedCount: number;
    skippedCount: number;
    partialCount: number;
    completionRate: number;
    completionPercent: number;
    listeningMs: number;
    uniqueTracks: number;
    uniqueArtists: number;
    uniqueGenres: number;
  };
  topArtists: TasteArtistStat[];
  topGenres: TasteGenreStat[];
  topTracks: TasteTrackStat[];
  recent: TasteRecentPlay[];
  feedback: TasteFeedbackSummary;
}

export interface DjPick {
  rank: number;
  trackId: number;
  title: string;
  artist: string;
  album: string | null;
  genre: string | null;
  reason: string;
  signals: {
    artistSessions: number;
    artistCompleted: number;
    artistFinishPercent: number | null;
    genreCountedPlays: number;
    trackCountedPlays: number;
    trackSkipped: number;
    liked: boolean;
  };
}

export interface DjQueueData {
  enoughData: boolean;
  minPlays: number;
  message: string | null;
  localOnly: true;
  network: false;
  model: false;
  machineLearning: false;
  feedback: TasteFeedbackSummary;
  excludedCount: number;
  picks: DjPick[];
  ruleNote: string;
}

export interface TasteFeedbackResponse {
  action: 'skip' | 'less_like';
  trackId: number;
  feedback: TasteFeedbackSummary;
  graph: TasteGraphData;
  dj: DjQueueData;
}

export interface PlayerReport {
  currentTrackId: number | null;
  title: string | null;
  artist: string | null;
  isPlaying: boolean;
  currentTimeMs: number;
  durationMs: number;
  queue: number[];
  queueIndex: number;
  volume: number;
  shuffle: boolean;
  repeatMode: 'off' | 'all' | 'one';
  eq?: unknown;
  at?: number;
  fresh?: boolean;
}

export interface PlayerNowPlayingData {
  report: PlayerReport | null;
  session: PlayerSession | null;
  source: 'live' | 'saved-session';
  fresh: boolean;
}

export interface YouTubePlaylistEntry {
  order: number;
  videoId: string;
  title: string;
  channel: string;
  durationMs: number;
  durationLabel: string;
  thumbnailUrl: string;
  videoUrl: string;
  rightsState: 'confirmed_free' | 'unknown' | 'blocked';
  rightsLabel: string;
  rightsNote: string;
  rightsEvidence: string | null;
  duplicateByVideoId: boolean;
  duplicateTrackId: number | null;
  duplicateLabel: string | null;
  canDownload: boolean;
  wishlistOnly: boolean;
  blocked: boolean;
  selectable: boolean;
  sourceCeiling: PlaylistSourceCeiling;
}

export interface PlaylistSourceCeiling {
  state: string;
  label: string;
  permanent: boolean;
  flacUpgradeClaimed: boolean;
  text: string;
}

export interface YouTubePlaylistPreview {
  canonicalUrl: string;
  playlistId: string;
  title: string;
  channel: string;
  count: number;
  entries: YouTubePlaylistEntry[];
  counts: { total: number; confirmedFree: number; unknown: number; blocked: number; alreadyInLibrary: number };
  fixture: boolean;
  fixtureLabel: string | null;
  sourceCeiling: PlaylistSourceCeiling;
  network: boolean;
  message: string | null;
}

export interface YouTubePlaylistJobEntry {
  order: number;
  videoId: string;
  title: string;
  channel: string;
  durationMs: number;
  durationLabel: string;
  thumbnailUrl: string;
  videoUrl: string;
  rightsState: 'confirmed_free' | 'unknown' | 'blocked';
  rightsLabel: string;
  rightsNote: string;
  rightsEvidence: string | null;
  selected: boolean;
  status: 'not_selected' | 'queued' | 'downloading' | 'importing' | 'imported' | 'duplicate_fingerprint' | 'duplicate_video' | 'failed' | 'wishlist' | 'blocked' | 'cancelled';
  message: string | null;
  trackId?: number;
  trackTitle?: string;
  trackArtist?: string;
  duplicateTrackId?: number | null;
  wishlistOnly?: boolean;
  wishlistExisting?: boolean;
  error?: { code: string; message: string; recovery?: string };
  sourceCeiling: PlaylistSourceCeiling;
}

export interface YouTubePlaylistJob {
  id: string;
  playlistTitle: string;
  channel: string;
  sourceUrl: string;
  fixture: boolean;
  fixtureLabel: string | null;
  status: 'running' | 'paused' | 'completed' | 'completed_with_errors' | 'cancelled';
  paused: boolean;
  cancelRequested: boolean;
  total: number;
  selectedCount: number;
  processed: number;
  imported: number;
  duplicates: number;
  duplicateFingerprint: number;
  duplicateVideoId: number;
  failed: number;
  wishlisted: number;
  blocked: number;
  cancelled: number;
  progressPercent: number;
  queueTotal: number;
  currentVideoId: string | null;
  playlistId: number | null;
  playlistName: string | null;
  playlistTrackIds: number[];
  sourceCeiling: PlaylistSourceCeiling;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  message?: string;
  playlistError?: string;
  entries: YouTubePlaylistJobEntry[];
}
