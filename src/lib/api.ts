import type {
  DoctorReport,
  ImportRecord,
  ImportResult,
  LibraryData,
  MetadataCandidate,
  MetadataSavePayload,
  Playlist,
  SettingsData,
  StatsData,
  Track,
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
  stats: () => request<StatsData>('/api/stats'),
  clearStats: () => request<{ cleared: number }>('/api/stats', { method: 'DELETE' }),
  settings: () => request<SettingsData>('/api/settings'),
  doctor: () => request<DoctorReport>('/api/doctor'),
  updateSettings: (patch: { convertToMp3?: boolean }) => request<SettingsData>('/api/settings', { method: 'PATCH', body: patch }),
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
