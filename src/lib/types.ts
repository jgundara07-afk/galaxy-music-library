export interface Track {
  id: number;
  title: string;
  artistId: number;
  artist: string;
  albumId: number | null;
  album: string | null;
  albumArtist: string;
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
  version: string;
}

export interface DoctorTool {
  path: string;
  found: boolean;
  version: string | null;
}

export interface DoctorReport {
  ok: boolean;
  app: string;
  version: string;
  generatedAt: string;
  node: string;
  offline: boolean;
  convertToMp3: boolean;
  database: { path: string; exists: boolean; journalMode: string | null; busyTimeout: number | null };
  folders: Record<string, { path: string; exists: boolean }>;
  tools: { ffmpeg: DoctorTool; ffprobe: DoctorTool; ytDlp: DoctorTool };
  mcp: { stdio: string; http: string };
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
  };
  topTracks: TopTrackStat[];
  topArtists: TopArtistStat[];
  topAlbums: TopAlbumStat[];
  daily: Array<{ date: string; plays: number }>;
  recent: Array<{ trackId: number; title: string; artist: string; playedAt: string; msPlayed: number }>;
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
