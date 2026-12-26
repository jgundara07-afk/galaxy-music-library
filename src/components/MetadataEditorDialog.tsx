import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ImagePlus,
  Info,
  LoaderCircle,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { LIBRARY_KEY, STATS_KEY, useLibrary } from '../lib/queries';
import { usePlayerStore } from '../lib/playerStore';
import { useUiStore } from '../lib/uiStore';
import type { ExplainField, MetadataCandidate } from '../lib/types';
import { AppDialog } from './Dialog';
import { Artwork } from './Artwork';

interface FormState {
  title: string;
  artist: string;
  album: string;
  trackNumber: string;
  year: string;
  genre: string;
}

interface CoverState {
  previewUrl: string | null;
  payload: { dataBase64: string; mime: string } | null;
  remove: boolean;
}

const EMPTY_FORM: FormState = { title: '', artist: '', album: '', trackNumber: '', year: '', genre: '' };
const EMPTY_COVER: CoverState = { previewUrl: null, payload: null, remove: false };

function mimeForFile(file: File): string | null {
  const type = (file.type || '').toLowerCase();
  if (['image/jpeg', 'image/png', 'image/webp'].includes(type)) return type;
  const ext = file.name.toLowerCase().split('.').pop() || '';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  return null;
}

function describeError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return [error.message, error.recovery].filter(Boolean).join(' ');
  }
  return fallback;
}

export function MetadataEditorDialog() {
  const editorTrackId = useUiStore((state) => state.editorTrackId);
  const closeEditor = useUiStore((state) => state.closeEditor);
  const showToast = useUiStore((state) => state.showToast);
  const { data: library } = useLibrary();
  const queryClient = useQueryClient();
  const releaseForFileEdit = usePlayerStore((state) => state.releaseForFileEdit);
  const currentTrackId = usePlayerStore((state) => state.currentTrackId);

  const track = editorTrackId !== null ? library?.tracks.find((item) => item.id === editorTrackId) : undefined;
  const extra = useQuery({
    queryKey: ['track-metadata-extra', editorTrackId],
    queryFn: () => api.trackMetadataExtra(editorTrackId as number),
    enabled: editorTrackId !== null && Boolean(track),
    staleTime: 10_000,
    retry: false,
  });
  const explain = useQuery({
    queryKey: ['track-explain', editorTrackId],
    queryFn: () => api.explainTrack(editorTrackId as number),
    enabled: editorTrackId !== null && Boolean(track),
    staleTime: 5_000,
    retry: false,
  });
  const [explainField, setExplainField] = useState<string | null>(null);

  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [cover, setCover] = useState<CoverState>(EMPTY_COVER);
  const [error, setError] = useState<string | null>(null);
  const [coverNote, setCoverNote] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<MetadataCandidate[]>([]);
  const [lookupDone, setLookupDone] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [usingCandidate, setUsingCandidate] = useState<string | null>(null);

  // Reset the form whenever a different track opens in the editor.
  useEffect(() => {
    if (editorTrackId === null || !track || track.id !== editorTrackId) return;
    setForm({
      title: track.title || '',
      artist: track.artist || '',
      album: track.album || '',
      trackNumber: track.trackNumber != null ? String(track.trackNumber) : '',
      year: track.year != null ? String(track.year) : '',
      genre: track.genre || '',
    });
    setCover({ previewUrl: track.coverUrl, payload: null, remove: false });
    setError(null);
    setCoverNote(null);
    setCandidates([]);
    setLookupDone(false);
    setLookupError(null);
    setUsingCandidate(null);
    setExplainField(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorTrackId, track?.id]);

  const refreshKnowledge = (trackId: number) => {
    void queryClient.invalidateQueries({ queryKey: ['track-metadata-extra', trackId] });
    void queryClient.invalidateQueries({ queryKey: ['track-explain', trackId] });
    void queryClient.invalidateQueries({ queryKey: ['reviews'] });
    void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
    void queryClient.invalidateQueries({ queryKey: STATS_KEY });
  };

  const applyTrackToForm = (next: { title?: string; artist?: string; album?: string | null; year?: number | null; genre?: string | null; trackNumber?: number | null } | undefined) => {
    if (!next) return;
    setForm((current) => ({
      ...current,
      ...(next.title !== undefined ? { title: next.title } : {}),
      ...(next.artist !== undefined ? { artist: next.artist } : {}),
      ...(next.album !== undefined ? { album: next.album || '' } : {}),
      ...(next.year !== undefined ? { year: next.year != null ? String(next.year) : '' } : {}),
      ...(next.genre !== undefined ? { genre: next.genre || '' } : {}),
      ...(next.trackNumber !== undefined ? { trackNumber: next.trackNumber != null ? String(next.trackNumber) : '' } : {}),
    }));
  };

  const enrichMutation = useMutation({
    mutationFn: (trackId: number) => api.enrichTrack(trackId),
    onSuccess: (summary, trackId) => {
      refreshKnowledge(trackId);
      applyTrackToForm((summary as { track?: Parameters<typeof applyTrackToForm>[0] }).track);
      const label = summary.error
        ? `Enrichment failed: ${summary.error}`
        : summary.offline
          ? `Offline mode: deterministic rules ran. ${summary.applied.length} fields applied with provenance, ${summary.queued.length} queued for review.`
          : `Enriched: ${summary.applied.length} fields applied with provenance, ${summary.queued.length} queued for review, ${summary.rejected} alternatives rejected.`;
      showToast(label, summary.error ? 'error' : summary.degraded ? 'info' : 'success');
    },
    onError: (err: unknown) => setError(describeError(err, 'Enrichment could not run for this track. Try again.')),
  });

  const revertMutation = useMutation({
    mutationFn: ({ trackId, field }: { trackId: number; field: string }) => api.revertField(trackId, field),
    onSuccess: (result, variables) => {
      refreshKnowledge(variables.trackId);
      applyTrackToForm(result.track);
      setExplainField(null);
      showToast(`Reverted ${variables.field.replace(/_/g, ' ')}. Your choice outranks automatic fills.`, 'success');
    },
    onError: (err: unknown) => setError(describeError(err, 'That field could not be reverted. Try again.')),
  });

  const saveMutation = useMutation({
    mutationFn: async (trackId: number) => {
      const trackNumber = form.trackNumber.trim() === '' ? null : Number(form.trackNumber);
      const year = form.year.trim() === '' ? null : Number(form.year);
      const payload = {
        title: form.title.trim(),
        artist: form.artist.trim(),
        album: form.album.trim(),
        trackNumber,
        year,
        genre: form.genre.trim() || null,
        ...(cover.payload ? { cover: cover.payload } : {}),
        ...(cover.remove && !cover.payload ? { removeCover: true } : {}),
      };
      return api.updateTrackMetadata(trackId, payload);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
      void queryClient.invalidateQueries({ queryKey: STATS_KEY });
      closeEditor();
    },
    onError: (err: unknown) => {
      setError(describeError(err, 'The metadata could not be saved. Try again.'));
    },
  });

  const lookupMutation = useMutation({
    mutationFn: (trackId: number) =>
      api.metadataSuggestions(trackId, {
        title: form.title.trim(),
        artist: form.artist.trim(),
        album: form.album.trim(),
      }),
    onSuccess: (data) => {
      setCandidates(data.candidates);
      setLookupDone(true);
      setLookupError(null);
    },
    onError: (err: unknown) => {
      setLookupDone(false);
      setLookupError(describeError(err, 'MusicBrainz could not be reached. Check your connection and try again.'));
    },
  });

  if (editorTrackId === null) return null;

  const update = (key: keyof FormState, value: string) => setForm((current) => ({ ...current, [key]: value }));

  const explainFields = explain.data?.fields ?? [];
  const activeExplain: ExplainField | undefined = explainField ? explainFields.find((entry) => entry.field === explainField) : undefined;
  const completeness = explain.data?.completeness || extra.data?.completeness;

  const editFromExplain = (entry: ExplainField) => {
    const raw = entry.value == null ? '' : typeof entry.value === 'object' ? JSON.stringify(entry.value) : String(entry.value);
    if (entry.field === 'title') update('title', raw);
    else if (entry.field === 'artist') update('artist', raw);
    else if (entry.field === 'album') update('album', raw);
    else if (entry.field === 'year') update('year', raw);
    else if (entry.field === 'genre') update('genre', raw);
    else if (entry.field === 'track_number') update('trackNumber', raw);
    setExplainField(null);
    showToast(`Copied the ${entry.field.replace(/_/g, ' ')} value into the form. Save to make it yours.`, 'info');
  };

  const handleCoverFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const mime = mimeForFile(file);
    if (!mime) {
      setError('Choose a JPG, PNG, or WebP image.');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setError('That image is larger than 8 MB. Choose a smaller image, then try again.');
      return;
    }
    try {
      const dataBase64 = await api.readImageFile(file);
      setCover({ previewUrl: `data:${mime};base64,${dataBase64}`, payload: { dataBase64, mime }, remove: false });
      setError(null);
      setCoverNote(null);
    } catch {
      setError('That image could not be read. Choose a different file.');
    }
  };

  const handleLookup = () => {
    if (!track) return;
    if (!form.title.trim()) {
      setLookupError('Add a title before looking up matches.');
      return;
    }
    setLookupError(null);
    setLookupDone(false);
    lookupMutation.mutate(track.id);
  };

  const useCandidate = async (candidate: MetadataCandidate) => {
    const key = `${candidate.recordingId || candidate.title}-${candidate.score}`;
    setUsingCandidate(key);
    setCoverNote(null);
    setForm((current) => ({
      ...current,
      title: candidate.title || current.title,
      artist: candidate.artist || current.artist,
      album: candidate.album || current.album,
      year: candidate.year != null ? String(candidate.year) : current.year,
    }));
    if (candidate.coverUrl) {
      try {
        const fetched = await api.fetchCandidateCover(candidate.coverUrl);
        setCover({ previewUrl: `data:${fetched.mime};base64,${fetched.dataBase64}`, payload: fetched, remove: false });
      } catch (err) {
        setCoverNote(describeError(err, 'The cover could not be loaded. The text details were filled in; choose a cover image if you like.'));
      }
    }
    setUsingCandidate(null);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!track) return;
    if (!form.title.trim()) {
      setError('Add a title before saving.');
      return;
    }
    if (form.title.trim().length > 200) {
      setError('Keep the title under 200 characters.');
      return;
    }
    if (!form.artist.trim()) {
      setError('Add an artist before saving.');
      return;
    }
    if (form.trackNumber.trim() !== '') {
      const n = Number(form.trackNumber);
      if (!Number.isInteger(n) || n < 1 || n > 999) {
        setError('Track number must be a whole number between 1 and 999, or left blank.');
        return;
      }
    }
    if (form.year.trim() !== '') {
      const y = Number(form.year);
      if (!Number.isInteger(y) || y < 1900 || y > 2100) {
        setError('Year must be a four-digit year between 1900 and 2100, or left blank.');
        return;
      }
    }
    setError(null);
    const wasPlaying = usePlayerStore.getState().currentTrackId === track.id;
    releaseForFileEdit(track.id);
    saveMutation.mutate(track.id, {
      onSuccess: () => {
        showToast(wasPlaying ? 'Metadata saved. Playback stopped while the file was updated; press play to resume.' : 'Metadata saved.', 'success');
      },
    });
  };

  const saving = saveMutation.isPending;

  return (
    <AppDialog
      open={editorTrackId !== null && Boolean(track)}
      onOpenChange={(open) => {
        if (!open && !saving) closeEditor();
      }}
      title="Edit metadata"
      description="Fix tags and cover art. Saving rewrites the MP3 on this PC and updates your library."
      wide
      testId="metadata-dialog"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={closeEditor} disabled={saving}>
            Cancel
          </button>
          <button type="submit" form="metadata-form" className="btn btn-primary" disabled={saving || !track} data-testid="save-metadata">
            {saving ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <CheckCircle2 size={16} aria-hidden="true" />}
            {saving ? 'Saving tags…' : 'Save changes'}
          </button>
        </>
      }
    >
      {track ? (
        <form id="metadata-form" onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
          {track.needsReview ? (
            <div className="review-callout flex items-start gap-3 px-4 py-3" role="status">
              <AlertCircle size={18} className="mt-0.5 shrink-0 text-glow" aria-hidden="true" />
              <div className="text-[14px] leading-relaxed text-ink">
                <span className="font-semibold">Needs review.</span>{' '}
                <span className="text-glow">
                  Embedded tags scored {track.metadataConfidence} out of 100. Confirm or correct the details below and save to clear the flag.
                </span>
              </div>
            </div>
          ) : null}

          <div className="grid gap-6 md:grid-cols-[200px_minmax(0,1fr)]">
            <div className="flex flex-col gap-3">
              <Artwork src={cover.previewUrl} alt={`${form.title || track.title} cover preview`} className="aspect-square w-full max-w-[200px]" />
              <div className="flex flex-wrap gap-2">
                <label className="btn btn-secondary btn-sm cursor-pointer">
                  <ImagePlus size={15} aria-hidden="true" />
                  Choose cover
                  <input type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" className="sr-only" onChange={handleCoverFile} data-testid="cover-file-input" />
                </label>
                {cover.previewUrl ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setCover({ previewUrl: null, payload: null, remove: true });
                      setCoverNote(null);
                    }}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                    Remove cover
                  </button>
                ) : null}
              </div>
              <p className="text-[12px] leading-relaxed text-glow">JPG, PNG, or WebP up to 8 MB. The cover is embedded in the file and saved with your library.</p>
              {coverNote ? (
                <p className="text-[12px] leading-relaxed text-rose" role="status">
                  {coverNote}
                </p>
              ) : null}
            </div>

            <div className="grid gap-4">
              <div>
                <label className="label" htmlFor="meta-title">
                  Title
                </label>
                <input
                  id="meta-title"
                  className="field"
                  value={form.title}
                  onChange={(event) => update('title', event.target.value)}
                  maxLength={220}
                  autoComplete="off"
                  data-testid="meta-title"
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="label" htmlFor="meta-artist">
                    Artist
                  </label>
                  <input
                    id="meta-artist"
                    className="field"
                    value={form.artist}
                    onChange={(event) => update('artist', event.target.value)}
                    maxLength={180}
                    autoComplete="off"
                    data-testid="meta-artist"
                  />
                </div>
                <div>
                  <label className="label" htmlFor="meta-album">
                    Album <span className="normal-case tracking-normal text-soft">(optional)</span>
                  </label>
                  <input
                    id="meta-album"
                    className="field"
                    value={form.album}
                    onChange={(event) => update('album', event.target.value)}
                    maxLength={220}
                    autoComplete="off"
                    data-testid="meta-album"
                  />
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label className="label" htmlFor="meta-track">
                    Track no.
                  </label>
                  <input
                    id="meta-track"
                    className="field"
                    value={form.trackNumber}
                    onChange={(event) => update('trackNumber', event.target.value)}
                    inputMode="numeric"
                    placeholder="1"
                    autoComplete="off"
                    data-testid="meta-track"
                  />
                </div>
                <div>
                  <label className="label" htmlFor="meta-year">
                    Year
                  </label>
                  <input
                    id="meta-year"
                    className="field"
                    value={form.year}
                    onChange={(event) => update('year', event.target.value)}
                    inputMode="numeric"
                    placeholder="2024"
                    autoComplete="off"
                    data-testid="meta-year"
                  />
                </div>
                <div>
                  <label className="label" htmlFor="meta-genre">
                    Genre
                  </label>
                  <input
                    id="meta-genre"
                    className="field"
                    value={form.genre}
                    onChange={(event) => update('genre', event.target.value)}
                    placeholder="Ambient"
                    maxLength={80}
                    autoComplete="off"
                    data-testid="meta-genre"
                  />
                </div>
              </div>
              <p className="text-[12px] leading-relaxed text-glow">
                {track.sourceType === 'youtube'
                  ? 'Imported from a YouTube link. Only keep downloads you own or have permission to use.'
                  : `Source file: ${track.originalName || 'local audio'}. Saving re-tags the file in place.`}
                {currentTrackId === track.id ? ' This track is loaded in the player, so playback pauses while the file is rewritten.' : ''}
              </p>
            </div>
          </div>

          <div className="panel-raised px-4 py-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-[14px] font-semibold text-ink">Look up missing details</h3>
                <p className="mt-1 text-[12px] leading-relaxed text-glow">
                  Search MusicBrainz using the title and artist above. A match is only a suggestion: nothing changes until you choose it and save.
                </p>
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={handleLookup} disabled={lookupMutation.isPending} data-testid="lookup-metadata">
                {lookupMutation.isPending ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <Search size={15} aria-hidden="true" />}
                {lookupMutation.isPending ? 'Looking up…' : 'Look up on MusicBrainz'}
              </button>
            </div>

            <div aria-live="polite" className="mt-3">
              {lookupError ? (
                <div className="flex items-start gap-2 text-[14px] text-rose" role="alert">
                  <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{lookupError}</span>
                </div>
              ) : null}
              {lookupDone && candidates.length === 0 ? (
                <p className="text-[14px] text-glow">No MusicBrainz matches were found for that title and artist. You can keep editing by hand.</p>
              ) : null}
              {candidates.length > 0 ? (
                <ul className="flex flex-col gap-2" data-testid="metadata-candidates">
                  {candidates.map((candidate, index) => {
                    const key = `${candidate.recordingId || candidate.title}-${candidate.score}`;
                    const strong = candidate.score > 90;
                    return (
                      <li key={`${key}-${index}`} className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-line bg-surface px-3 py-2.5">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[14px] font-semibold text-ink">{candidate.title}</div>
                          <div className="truncate text-[12px] text-glow">
                            {[candidate.artist, candidate.album, candidate.year].filter(Boolean).join(' / ')}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className={strong ? 'badge badge-tyrian' : 'badge'} title="MusicBrainz match score out of 100">
                            Match {candidate.score}
                          </span>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => void useCandidate(candidate)}
                            disabled={usingCandidate === key}
                          >
                            {usingCandidate === key ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : null}
                            Use this match
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          </div>

          <div className="panel-raised px-4 py-4" data-testid="metadata-extra">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-[14px] font-semibold text-ink">Library knowledge</h3>
                <p className="mt-1 text-[12px] leading-relaxed text-glow">
                  Dates, credits, samples, musical estimates, quality and provenance live here. Every auto-filled field carries a source row.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => track && enrichMutation.mutate(track.id)}
                disabled={enrichMutation.isPending}
                data-testid="enrich-track"
              >
                {enrichMutation.isPending ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <Sparkles size={15} aria-hidden="true" />}
                {enrichMutation.isPending ? 'Enriching…' : 'Enrich'}
              </button>
            </div>
            {completeness ? (
              <div className="mt-3" data-testid="completeness-score">
                <div className="flex items-center justify-between gap-3 text-[12px]">
                  <span className="font-mono text-glow">Completeness</span>
                  <span className="font-mono text-ink">{completeness.score} / 100</span>
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-ground" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={completeness.score} aria-label="Metadata completeness">
                  <div className="h-full rounded-full bg-bright" style={{ width: `${Math.max(0, Math.min(100, completeness.score))}%` }} />
                </div>
                {completeness.missing.length > 0 ? (
                  <p className="mt-1.5 text-[12px] leading-relaxed text-glow" data-testid="completeness-missing">
                    Missing: {completeness.missing.map((item) => item.replace(/_/g, ' ')).join(', ')}
                  </p>
                ) : (
                  <p className="mt-1.5 text-[12px] text-glow" data-testid="completeness-missing">
                    Nothing missing.
                  </p>
                )}
              </div>
            ) : null}
            {explainFields.length > 0 ? (
              <div className="mt-3" data-testid="explain-fields">
                <h4 className="label !mb-1">Explain a field</h4>
                <div className="flex flex-wrap gap-1.5">
                  {explainFields.map((entry) => (
                    <button
                      key={entry.field}
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setExplainField(entry.field)}
                      data-testid={`explain-field-${entry.field}`}
                    >
                      <Info size={13} aria-hidden="true" />
                      {entry.field.replace(/_/g, ' ')}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {extra.isPending ? (
              <p className="mt-3 text-[12px] text-glow">Reading track details…</p>
            ) : extra.isError || !extra.data ? (
              <p className="mt-3 text-[12px] text-rose" role="alert">
                Track details could not be read. Close and reopen this track to try again.
              </p>
            ) : (
              <div className="mt-3 grid gap-4 sm:grid-cols-2">
                <div data-testid="extra-dates">
                  <h4 className="label !mb-1">Dates</h4>
                  <p className="text-[12px] leading-relaxed text-glow">
                    {extra.data.dates.recorded || extra.data.dates.leaked || extra.data.dates.released || extra.data.dates.uploaded
                      ? 'Dates are listed with their source in provenance below.'
                      : 'No recorded, leaked, released or uploaded dates yet. The year field stays the display year.'}
                  </p>
                </div>
                <div data-testid="extra-version">
                  <h4 className="label !mb-1">Version and era</h4>
                  <p className="text-[12px] leading-relaxed text-glow">
                    {extra.data.identity.versionType === 'unknown' && extra.data.identity.releaseStatus === 'unknown' && !extra.data.identity.era
                      ? 'Version type, release status and era are not set yet.'
                      : `Version: ${extra.data.identity.versionType}. Status: ${extra.data.identity.releaseStatus}.${extra.data.identity.era ? ` Era: ${extra.data.identity.era}.` : ''}`}
                  </p>
                </div>
                <div data-testid="extra-credits">
                  <h4 className="label !mb-1">Credits and samples</h4>
                  <p className="text-[12px] leading-relaxed text-glow">
                    {extra.data.credits.length === 0 && extra.data.samples.length === 0
                      ? 'No credits or samples yet. Unknown credits stay unknown.'
                      : `${extra.data.credits.length} credits and ${extra.data.samples.length} samples recorded.`}
                  </p>
                </div>
                <div data-testid="extra-musical">
                  <h4 className="label !mb-1">Musical attributes</h4>
                  <p className="text-[12px] leading-relaxed text-glow">
                    {extra.data.musical.bpm == null && !extra.data.musical.key && extra.data.musical.loudnessLufs == null
                      ? 'No BPM, key or loudness estimates yet. Estimates are labeled when they arrive.'
                      : 'Musical estimates are recorded for this track.'}
                  </p>
                </div>
                <div data-testid="extra-quality">
                  <h4 className="label !mb-1">Quality</h4>
                  <p className="text-[12px] leading-relaxed text-glow">
                    {extra.data.quality
                      ? `Label: ${extra.data.quality.qualityLabel.replace(/_/g, ' ')}. Source ceiling: ${extra.data.quality.sourceCeiling.replace(/_/g, ' ')}.`
                      : 'Quality analysis pending. Format and bitrate above are read from the file; no quality label yet.'}
                  </p>
                </div>
                <div data-testid="extra-provenance">
                  <h4 className="label !mb-1">Provenance</h4>
                  <p className="text-[12px] leading-relaxed text-glow">
                    {extra.data.provenance.length === 0
                      ? 'No provenance records yet. Auto-filled fields will show their source and tier here.'
                      : `${extra.data.provenance.length} provenance records.`}
                  </p>
                </div>
              </div>
            )}
          </div>

          {explainField !== null ? (
            <section
              className="mt-4 rounded-[12px] border border-line bg-ground p-4 shadow-lg sm:p-5"
              aria-label="Why this value"
              data-testid="explain-drawer"
            >
              <div className="sticky top-0 z-10 -mx-4 -mt-4 flex items-start justify-between gap-3 border-b border-line bg-ground px-4 py-3 sm:-mx-5 sm:-mt-5 sm:px-5">
                <div>
                  <div className="font-mono text-[11px] uppercase tracking-[0.12em] text-glow">Why this value</div>
                  <h3 className="mt-1 text-[18px] font-semibold text-ink">{explainField.replace(/_/g, ' ')}</h3>
                </div>
                <button type="button" className="icon-btn" aria-label="Close explain drawer" onClick={() => setExplainField(null)} data-testid="explain-close">
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
              {explain.isPending ? (
                <p className="mt-4 text-[14px] text-glow">Reading provenance…</p>
              ) : explain.isError || !activeExplain ? (
                <p className="mt-4 text-[14px] text-rose" role="alert">
                  Provenance could not be read for this field. Close and try again.
                </p>
              ) : (
                <div className="mt-4 flex flex-col gap-4 text-[14px]">
                  <div>
                    <div className="label !mb-1">Current value</div>
                    <div className="break-words font-mono text-[16px] text-ink" data-testid="explain-value">
                      {activeExplain.value == null || activeExplain.value === '' ? 'Not set' : typeof activeExplain.value === 'object' ? JSON.stringify(activeExplain.value) : String(activeExplain.value)}
                    </div>
                    <div className="mt-1 font-mono text-[12px] text-glow" data-testid="explain-tier">
                      Tier: {activeExplain.tier || 'none'}
                      {activeExplain.confidence != null ? ` / Confidence: ${activeExplain.confidence} / 100` : ''}
                    </div>
                  </div>
                  <div>
                    <div className="label !mb-1">Source</div>
                    <div className="text-ink" data-testid="explain-source">{activeExplain.sourceName || 'No source row yet'}{activeExplain.sourceType ? ` (${activeExplain.sourceType.replace(/_/g, ' ')})` : ''}</div>
                    {activeExplain.sourceUrl ? (
                      <a className="mt-1 block break-all text-[12px] text-bright underline underline-offset-2" href={activeExplain.sourceUrl} target="_blank" rel="noreferrer noopener" data-testid="explain-source-link">
                        {activeExplain.sourceUrl}
                      </a>
                    ) : (
                      <p className="mt-1 text-[12px] text-glow">No external link for this source.</p>
                    )}
                  </div>
                  <div>
                    <div className="label !mb-1">Evidence quote</div>
                    <blockquote className="rounded-[8px] border border-line bg-raised px-3 py-2 text-[14px] leading-relaxed text-ink" data-testid="explain-quote">
                      {activeExplain.quote || 'No quote stored.'}
                    </blockquote>
                    <p className="mt-1 text-[12px] text-glow">Retrieved: {activeExplain.retrievedAt || 'not recorded'}</p>
                    {activeExplain.note ? <p className="mt-1 text-[12px] text-glow">Note: {activeExplain.note}</p> : null}
                  </div>
                  {activeExplain.rejected.length > 0 ? (
                    <div data-testid="explain-rejected">
                      <div className="label !mb-1">Alternatives rejected</div>
                      <ul className="flex flex-col gap-2">
                        {activeExplain.rejected.map((item) => (
                          <li key={item.id} className="rounded-[8px] border border-line bg-ground px-3 py-2 text-[12px] leading-relaxed">
                            <div className="font-mono text-ink">{item.value == null ? 'blank' : typeof item.value === 'object' ? JSON.stringify(item.value) : String(item.value)}</div>
                            <div className="text-glow">{item.sourceName || item.sourceType} / tier {item.tier || 'none'} / confidence {item.confidence ?? 'n a'}</div>
                            {item.quote ? <div className="mt-0.5 text-soft">“{item.quote}”</div> : null}
                            {item.note ? <div className="mt-0.5 font-mono text-glow">{item.note}</div> : null}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {activeExplain.history.length > 0 ? (
                    <div>
                      <div className="label !mb-1">Earlier applied values</div>
                      <ul className="flex flex-col gap-1 font-mono text-[12px] text-glow">
                        {activeExplain.history.map((item) => (
                          <li key={item.id}>{item.value == null ? 'blank' : String(typeof item.value === 'object' ? JSON.stringify(item.value) : item.value)} / {item.sourceName || item.sourceType}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  <div className="flex flex-wrap gap-2 border-t border-line pt-4">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => editFromExplain(activeExplain)}
                      disabled={!['title', 'artist', 'album', 'year', 'genre', 'track_number'].includes(activeExplain.field)}
                      title={['title', 'artist', 'album', 'year', 'genre', 'track_number'].includes(activeExplain.field) ? 'Copy this value into the form above, then save it as your edit.' : 'Edit this field directly in the form above.'}
                      data-testid="explain-edit"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => track && revertMutation.mutate({ trackId: track.id, field: activeExplain.field })}
                      disabled={revertMutation.isPending}
                      data-testid="explain-revert"
                    >
                      {revertMutation.isPending ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <RotateCcw size={14} aria-hidden="true" />}
                      Revert field
                    </button>
                  </div>
                </div>
              )}
            </section>
          ) : null}

          {error ? (
            <div className="flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2.5 text-[14px] text-rose" role="alert" data-testid="metadata-error">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          ) : null}
        </form>
      ) : (
        <p className="text-[14px] text-glow">That track is no longer in your library.</p>
      )}
    </AppDialog>
  );
}
