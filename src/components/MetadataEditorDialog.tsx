import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ImagePlus,
  Info,
  LoaderCircle,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { LIBRARY_KEY, STATS_KEY, useLibrary } from '../lib/queries';
import { usePlayerStore } from '../lib/playerStore';
import { useUiStore } from '../lib/uiStore';
import type { ExplainField, MetadataCandidate, ResearchSummary } from '../lib/types';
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
const CREDIT_ROLES = ['primary_artist', 'featured_artist', 'producer', 'co_producer', 'writer', 'composer', 'arranger', 'mixer', 'mastering', 'engineer', 'sample_source_artist', 'performer'];
const QUALITY_LABEL_TEXT: Record<string, string> = {
  verified_lossless: 'Verified Lossless',
  lossless_container_unverified: 'Lossless Container Unverified',
  suspect_transcode: 'Suspect Transcode',
  lossy_high: 'Lossy High',
  lossy_source_ceiling: 'Lossy Source Ceiling',
  unknown: 'Unknown',
};
const SOURCE_CEILING_TEXT: Record<string, string> = {
  lossless_source: 'Lossless source',
  lossy_source: 'Lossy source (permanent)',
  unknown: 'Unknown',
};

function qualityLabelText(label: string | null | undefined): string {
  return QUALITY_LABEL_TEXT[String(label || 'unknown')] || 'Unknown';
}

function roleLabel(role: string): string {
  return role.replace(/_/g, ' ');
}

function formatExplainValue(value: unknown): string {
  if (value == null || value === '') return 'Not set';
  if (Array.isArray(value)) {
    if (value.length === 0) return 'None';
    return value
      .map((entry, index) => {
        if (entry && typeof entry === 'object') {
          const item = entry as Record<string, unknown>;
          if ('personName' in item) return `${index + 1}. ${String(item.personName)} (${roleLabel(String(item.role || ''))})`;
          if ('sampledTitle' in item || 'sampledArtist' in item) {
            return `${index + 1}. ${String(item.sampledTitle || 'Unknown title')} / ${String(item.sampledArtist || 'Unknown artist')}${item.sampledYear ? ` (${item.sampledYear})` : ' / year unknown'}`;
          }
        }
        return `${index + 1}. ${String(entry)}`;
      })
      .join('\n');
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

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
  const openQualityEvidence = useUiStore((state) => state.openQualityEvidence);
  const showToast = useUiStore((state) => state.showToast);
  const navigate = useNavigate();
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
  const researchInfo = useQuery({
    queryKey: ['research-status'],
    queryFn: () => api.researchStatus(),
    enabled: editorTrackId !== null && Boolean(track),
    staleTime: 0,
    retry: false,
  });
  const [explainField, setExplainField] = useState<string | null>(null);
  const [researchOutcome, setResearchOutcome] = useState<ResearchSummary | null>(null);
  const [creditDraft, setCreditDraft] = useState<{ id: number | null; personName: string; role: string } | null>(null);
  const [sampleDraft, setSampleDraft] = useState<{ id: number | null; sampledTitle: string; sampledArtist: string; sampledYear: string } | null>(null);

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
    setCreditDraft(null);
    setSampleDraft(null);
    setResearchOutcome(null);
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

  const researchMutation = useMutation({
    mutationFn: ({ trackId }: { trackId: number }) => api.runResearch(trackId),
    onSuccess: (summary, variables) => {
      setResearchOutcome(summary);
      refreshKnowledge(variables.trackId);
      void queryClient.invalidateQueries({ queryKey: ['research-status'] });
      if (!summary.available) {
        showToast(summary.label || 'Research unavailable. The track was not changed.', 'info');
        return;
      }
      if (summary.reviewId) {
        const cost = summary.job?.costCents ?? summary.actualCostCents ?? 0;
        showToast(
          `Research finished: ${summary.accepted?.length ?? 0} fields queued for review. Track row unchanged. Job #${summary.jobId}, cost ${cost} cents${summary.lane === 'cloud' ? ' (cloud)' : summary.fixture ? ' (fixture, not live)' : ''}.`,
          'success',
        );
        closeEditor();
        navigate('/review');
        return;
      }
      showToast('Research returned no supported fields. Nothing was queued and the track was not changed.', 'info');
    },
    onError: (err: unknown) => setError(describeError(err, 'Research could not run for this track. The track was not changed.')),
  });

  const listEditMutation = useMutation({
    mutationFn: async (input: { trackId: number; kind: 'credit' | 'sample'; action: 'save' | 'delete'; id?: number; personName?: string; role?: string; sampledTitle?: string; sampledArtist?: string; sampledYear?: number | null }) => {
      if (input.kind === 'credit') {
        if (input.action === 'delete') return api.deleteCredit(input.trackId, input.id as number);
        return api.saveCredit(input.trackId, { ...(input.id != null ? { creditId: input.id } : {}), personName: input.personName || '', role: input.role || '' });
      }
      if (input.action === 'delete') return api.deleteSample(input.trackId, input.id as number);
      return api.saveSample(input.trackId, {
        ...(input.id != null ? { sampleId: input.id } : {}),
        sampledTitle: input.sampledTitle || '',
        sampledArtist: input.sampledArtist || '',
        sampledYear: input.sampledYear ?? null,
      });
    },
    onSuccess: (_result, input) => {
      setCreditDraft(null);
      setSampleDraft(null);
      refreshKnowledge(input.trackId);
      showToast(
        input.kind === 'credit'
          ? input.action === 'delete'
            ? 'Credit removed. Your edit is saved with user-tier provenance.'
            : 'Credit saved with user-tier provenance.'
          : input.action === 'delete'
            ? 'Sample removed. Your edit is saved with user-tier provenance.'
            : 'Sample saved with user-tier provenance.',
        'success',
      );
    },
    onError: (err: unknown) => setError(describeError(err, 'That credit or sample could not be saved. Try again.')),
  });

  const qualityMutation = useMutation({
    mutationFn: (trackId: number) => api.analyzeTrackQuality(trackId),
    onSuccess: (result, trackId) => {
      queryClient.setQueryData(['track-metadata-extra', trackId], result.extra);
      refreshKnowledge(trackId);
      void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
      const label = qualityLabelText(result.quality?.qualityLabel);
      showToast(`Quality label: ${label}. The audio file was not changed.`, result.quality?.qualityLabel === 'unknown' ? 'info' : 'success');
    },
    onError: (err: unknown) => setError(describeError(err, 'Quality analysis could not run for this track. Try again.')),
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

  const saveCreditDraft = () => {
    if (!track || !creditDraft) return;
    if (!creditDraft.personName.trim()) {
      setError('Add a name for this credit.');
      return;
    }
    setError(null);
    listEditMutation.mutate({ trackId: track.id, kind: 'credit', action: 'save', id: creditDraft.id ?? undefined, personName: creditDraft.personName.trim(), role: creditDraft.role });
  };

  const saveSampleDraft = () => {
    if (!track || !sampleDraft) return;
    if (!sampleDraft.sampledTitle.trim() && !sampleDraft.sampledArtist.trim()) {
      setError('Add a title or an artist for this sample.');
      return;
    }
    let sampledYear: number | null = null;
    if (sampleDraft.sampledYear.trim() !== '') {
      const year = Number(sampleDraft.sampledYear);
      if (!Number.isInteger(year) || year < 1900 || year > 2100) {
        setError('Sample year must be a four-digit year between 1900 and 2100, or left blank.');
        return;
      }
      sampledYear = year;
    }
    setError(null);
    listEditMutation.mutate({
      trackId: track.id,
      kind: 'sample',
      action: 'save',
      id: sampleDraft.id ?? undefined,
      sampledTitle: sampleDraft.sampledTitle.trim(),
      sampledArtist: sampleDraft.sampledArtist.trim(),
      sampledYear,
    });
  };

  const explainFields = explain.data?.fields ?? [];
  const activeExplain: ExplainField | undefined = explainField ? explainFields.find((entry) => entry.field === explainField) : undefined;
  const researchJobsForTrack = (researchInfo.data?.recentJobs || []).filter((job) => job.trackId === track?.id);
  const researchBlockedReason = researchInfo.isError
    ? 'Research unavailable: the lane status could not be read.'
    : researchInfo.data?.status.degraded
      ? `Research unavailable: ${researchInfo.data.status.error || 'the lane is not ready.'}${researchInfo.data.status.hint ? ` ${researchInfo.data.status.hint}` : ''}`
      : null;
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
              <div className="flex flex-wrap items-center gap-2">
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
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => track && researchMutation.mutate({ trackId: track.id })}
                  disabled={researchMutation.isPending || !researchInfo.data || Boolean(researchInfo.data.status.degraded) || Boolean(researchInfo.isError)}
                  title={researchBlockedReason || 'Ask the configured research lane for missing fields. Results go to review first.'}
                  data-testid="research-track"
                >
                  {researchMutation.isPending ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <ShieldCheck size={15} aria-hidden="true" />}
                  {researchMutation.isPending ? 'Researching…' : 'Research'}
                </button>
              </div>
            </div>
            <div className="mt-3 rounded-[8px] border border-line bg-surface px-3 py-2.5" data-testid="research-track-panel">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="label !mb-0">Research</h4>
                <span className="font-mono text-[11px] text-glow" data-testid="research-lane-label">
                  {researchInfo.data ? `Lane: ${researchInfo.data.status.lane}${researchInfo.data.status.model ? ` / ${researchInfo.data.status.model}` : ''}` : 'Checking the research lane…'}
                </span>
              </div>
              <p className="mt-1 text-[12px] leading-relaxed text-glow" data-testid="research-privacy-label">
                {researchInfo.data
                  ? `Privacy: ${researchInfo.data.privacyLabel}`
                  : researchInfo.isError
                    ? 'Privacy label could not be read.'
                    : 'Reading the lane privacy label.'}
              </p>
              {researchMutation.isPending ? (
                <p className="mt-2 flex items-start gap-2 text-[12px] leading-relaxed text-ink" data-testid="research-running">
                  <LoaderCircle size={14} className="mt-0.5 shrink-0 spin" aria-hidden="true" />
                  <span>Research running on the {researchInfo.data?.status.lane || 'configured'} lane. The track row is not changed until you accept in review.</span>
                </p>
              ) : researchInfo.isError || researchBlockedReason ? (
                <div className="mt-2 rounded-[8px] border border-line bg-ground px-3 py-2 text-[12px] leading-relaxed text-soft" data-testid="research-unavailable">
                  <p className="font-semibold text-ink">Research unavailable.</p>
                  {researchInfo.data?.status.error ? <p className="mt-1">{researchInfo.data.status.error}</p> : null}
                  {!researchInfo.data && researchInfo.isError ? <p className="mt-1">{describeError(researchInfo.error, 'The lane status could not be read.')}</p> : null}
                  {researchInfo.data?.status.hint ? <p className="mt-1" data-testid="research-hint">{researchInfo.data.status.hint}</p> : null}
                  <p className="mt-1" data-testid="research-setup-line">Research needs a local Ollama or llama.cpp model. Enrich (deterministic rules) still works without one.</p>
                  <p className="mt-1">Cached sources were kept. No result was invented and no field was changed. Track fields stay as they are.</p>
                  <button type="button" className="btn btn-secondary btn-sm mt-2" onClick={() => track && researchMutation.mutate({ trackId: track.id })} disabled={researchMutation.isPending} data-testid="research-retry">
                    {researchMutation.isPending ? 'Retrying…' : 'Retry research'}
                  </button>
                </div>
              ) : researchOutcome && !researchOutcome.available ? (
                <div className="mt-2 rounded-[8px] border border-line px-3 py-2 text-[12px] leading-relaxed text-soft" data-testid="research-unavailable">
                  <p className="font-semibold text-ink">Research unavailable.</p>
                  <p className="mt-1">{researchOutcome.label}</p>
                  {researchOutcome.error ? <p className="mt-1">{researchOutcome.error}</p> : null}
                  <p className="mt-1">No result was invented. Track fields stay as they are.</p>
                </div>
              ) : researchOutcome && researchOutcome.available && !researchOutcome.reviewId ? (
                <div className="mt-2 rounded-[8px] border border-line px-3 py-2 text-[12px] leading-relaxed text-soft" data-testid="research-nothing">
                  <p className="font-semibold text-ink">Research returned nothing.</p>
                  <p className="mt-1">Research returned no supported fields. Nothing was queued. The track was not changed. Unknown fields stay unknown and need a checked citation first.</p>
                </div>
              ) : researchInfo.data && researchJobsForTrack.length === 0 ? (
                <p className="mt-2 text-[12px] leading-relaxed text-glow" data-testid="research-none-yet">
                  No research yet for this track. Missing fields stay unknown until you run Research.
                </p>
              ) : null}
              {researchOutcome?.rejected?.length ? (
                <div className="mt-2 rounded-[8px] border border-line bg-ground px-3 py-2 text-[12px] leading-relaxed" data-testid="research-rejected">
                  <p className="font-semibold text-ink">Rejected proposals (not applied)</p>
                  <ul className="mt-1 flex flex-col gap-1">
                    {researchOutcome.rejected.map((entry, index) => (
                      <li key={`${entry.field || 'output'}-${index}`} className="font-mono text-ink">
                        {entry.field ? entry.field.replace(/_/g, ' ') : 'output'}: {entry.reason || 'rejected_by_validator'} — not applied.
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {researchInfo.data ? (
                <div className="mt-2" data-testid="research-job-log">
                  <div className="label !mb-1">Job log</div>
                  {researchJobsForTrack.length > 0 ? (
                    <ul className="flex flex-col gap-1 font-mono text-[11px] leading-relaxed text-glow">
                      {researchJobsForTrack.slice(0, 3).map((job) => (
                        <li key={job.id} data-testid={`research-job-${job.id}`}>
                          #{job.id} {job.status} / {job.lane === 'fixture' ? 'fixture (not live)' : job.lane || 'none'}
                          {job.model ? ` / ${job.model}` : ''} / cost {job.costCents} cents{job.lane === 'cloud' ? ' (cloud)' : ''}
                          {job.error ? ` / ${job.error}` : ''}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="font-mono text-[11px] text-glow">No research jobs yet for this track. Nothing was sent to a model.</p>
                  )}
                </div>
              ) : null}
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
                  {(['released', 'leaked', 'recorded', 'uploaded'] as const).some((key) => extra.data.dates[key]) ? (
                    <ul className="flex flex-col gap-1 text-[12px] leading-relaxed">
                      {(['released', 'leaked', 'recorded', 'uploaded'] as const)
                        .filter((key) => extra.data.dates[key])
                        .map((key) => (
                          <li key={key} className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-glow">{key}</span>
                            <span className="font-mono text-ink">{extra.data.dates[key]}</span>
                            {explainFields.some((entry) => entry.field === `${key}_date`) ? (
                              <button type="button" className="btn btn-ghost btn-sm !px-2 !py-0.5 text-[11px]" onClick={() => setExplainField(`${key}_date`)} data-testid={`explain-date-${key}`}>
                                Explain
                              </button>
                            ) : null}
                          </li>
                        ))}
                    </ul>
                  ) : (
                    <p className="text-[12px] leading-relaxed text-glow">No recorded, leaked, released or uploaded dates yet. The year field stays the display year.</p>
                  )}
                  {extra.data.displayYear != null ? <p className="mt-1 text-[12px] text-glow">Display year: {extra.data.displayYear}</p> : null}
                </div>
                <div data-testid="extra-version">
                  <h4 className="label !mb-1">Version and era</h4>
                  <p className="text-[12px] leading-relaxed text-glow">
                    {extra.data.identity.versionType === 'unknown' && extra.data.identity.releaseStatus === 'unknown' && !extra.data.identity.era
                      ? 'Version type, release status and era are not set yet.'
                      : `Version: ${extra.data.identity.versionType}. Status: ${extra.data.identity.releaseStatus}.${extra.data.identity.era ? ` Era: ${extra.data.identity.era}.` : ''}`}
                  </p>
                </div>
                <div data-testid="extra-credits" className="sm:col-span-2">
                  <h4 className="label !mb-2">Credits and samples</h4>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div data-testid="credits-section">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h5 className="text-[12px] font-semibold text-ink">Credits</h5>
                        <div className="flex flex-wrap gap-1.5">
                          {explainFields.some((entry) => entry.field === 'credits') ? (
                            <>
                              <button type="button" className="btn btn-ghost btn-sm !px-2 !py-0.5 text-[11px]" onClick={() => setExplainField('credits')} data-testid="credits-explain">
                                <Info size={12} aria-hidden="true" /> Explain
                              </button>
                              <button type="button" className="btn btn-ghost btn-sm !px-2 !py-0.5 text-[11px]" onClick={() => track && revertMutation.mutate({ trackId: track.id, field: 'credits' })} disabled={revertMutation.isPending} data-testid="credits-revert">
                                <RotateCcw size={12} aria-hidden="true" /> Revert credits
                              </button>
                            </>
                          ) : null}
                        </div>
                      </div>
                      {extra.data.credits.length === 0 && !creditDraft ? (
                        <p className="mt-1.5 text-[12px] leading-relaxed text-glow" data-testid="credits-empty">
                          No credits recorded yet. Unknown credits stay unknown.
                        </p>
                      ) : (
                        <ul className="mt-1.5 flex flex-col gap-1.5" data-testid="credits-list">
                          {extra.data.credits.map((credit) => (
                            <li key={credit.id} className="rounded-[8px] border border-line bg-surface px-2.5 py-2 text-[12px]" data-testid={`credit-row-${credit.id}`}>
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="truncate font-semibold text-ink">{credit.personName}</div>
                                  <div className="font-mono text-glow">{roleLabel(credit.role)}</div>
                                </div>
                                <div className="flex gap-1">
                                  <button type="button" className="btn btn-ghost btn-sm !px-2 !py-0.5" aria-label={`Edit credit ${credit.personName}`} onClick={() => setCreditDraft({ id: credit.id, personName: credit.personName || '', role: credit.role })} data-testid={`credit-edit-${credit.id}`}>
                                    <Pencil size={12} aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm !px-2 !py-0.5"
                                    aria-label={`Remove credit ${credit.personName}`}
                                    onClick={() => track && listEditMutation.mutate({ trackId: track.id, kind: 'credit', action: 'delete', id: credit.id })}
                                    disabled={listEditMutation.isPending}
                                    data-testid={`credit-remove-${credit.id}`}
                                  >
                                    <Trash2 size={12} aria-hidden="true" />
                                  </button>
                                </div>
                              </div>
                              <div className="mt-1 font-mono text-[11px] text-glow" data-testid={`credit-source-${credit.id}`}>
                                Source: {credit.source || 'unknown'}
                                {credit.confidence != null ? ` / confidence ${credit.confidence}` : ''}
                                {credit.provenanceId ? ` / provenance #${credit.provenanceId}` : ' / no provenance row'}
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                      {creditDraft ? (
                        <div className="mt-2 rounded-[8px] border border-line bg-ground p-2.5" data-testid="credit-form">
                          <label className="label !mb-1" htmlFor="credit-role">Role</label>
                          <select id="credit-role" className="field" value={creditDraft.role} onChange={(event) => setCreditDraft((current) => (current ? { ...current, role: event.target.value } : current))} data-testid="credit-role">
                            {CREDIT_ROLES.map((role) => (
                              <option key={role} value={role}>
                                {roleLabel(role)}
                              </option>
                            ))}
                          </select>
                          <label className="label mt-2 !mb-1" htmlFor="credit-name">Name</label>
                          <input id="credit-name" className="field" value={creditDraft.personName} maxLength={200} autoComplete="off" onChange={(event) => setCreditDraft((current) => (current ? { ...current, personName: event.target.value } : current))} placeholder="Person or group" data-testid="credit-name" />
                          <div className="mt-2 flex flex-wrap gap-2">
                            <button type="button" className="btn btn-primary btn-sm" onClick={saveCreditDraft} disabled={listEditMutation.isPending} data-testid="credit-save">
                              {listEditMutation.isPending ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : null}
                              Save credit
                            </button>
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCreditDraft(null)} disabled={listEditMutation.isPending} data-testid="credit-cancel">
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button type="button" className="btn btn-secondary btn-sm mt-2" onClick={() => setCreditDraft({ id: null, personName: '', role: 'producer' })} data-testid="credit-add">
                          <Plus size={13} aria-hidden="true" /> Add credit
                        </button>
                      )}
                    </div>

                    <div data-testid="samples-section">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h5 className="text-[12px] font-semibold text-ink">Samples</h5>
                        <div className="flex flex-wrap gap-1.5">
                          {explainFields.some((entry) => entry.field === 'samples') ? (
                            <>
                              <button type="button" className="btn btn-ghost btn-sm !px-2 !py-0.5 text-[11px]" onClick={() => setExplainField('samples')} data-testid="samples-explain">
                                <Info size={12} aria-hidden="true" /> Explain
                              </button>
                              <button type="button" className="btn btn-ghost btn-sm !px-2 !py-0.5 text-[11px]" onClick={() => track && revertMutation.mutate({ trackId: track.id, field: 'samples' })} disabled={revertMutation.isPending} data-testid="samples-revert">
                                <RotateCcw size={12} aria-hidden="true" /> Revert samples
                              </button>
                            </>
                          ) : null}
                        </div>
                      </div>
                      {extra.data.samples.length === 0 && !sampleDraft ? (
                        <p className="mt-1.5 text-[12px] leading-relaxed text-glow" data-testid="samples-empty">
                          No samples recorded yet. Unknown samples stay unknown.
                        </p>
                      ) : (
                        <ul className="mt-1.5 flex flex-col gap-1.5" data-testid="samples-list">
                          {extra.data.samples.map((sample) => (
                            <li key={sample.id} className="rounded-[8px] border border-line bg-surface px-2.5 py-2 text-[12px]" data-testid={`sample-row-${sample.id}`}>
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="truncate font-semibold text-ink">{sample.sampledTitle || 'Unknown title'}</div>
                                  <div className="truncate text-glow">
                                    {sample.sampledArtist || 'Unknown artist'} / {sample.sampledYear != null ? sample.sampledYear : 'year unknown'}
                                  </div>
                                </div>
                                <div className="flex gap-1">
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm !px-2 !py-0.5"
                                    aria-label={`Edit sample ${sample.sampledTitle || 'Unknown title'}`}
                                    onClick={() => setSampleDraft({ id: sample.id, sampledTitle: sample.sampledTitle || '', sampledArtist: sample.sampledArtist || '', sampledYear: sample.sampledYear != null ? String(sample.sampledYear) : '' })}
                                    data-testid={`sample-edit-${sample.id}`}
                                  >
                                    <Pencil size={12} aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm !px-2 !py-0.5"
                                    aria-label={`Remove sample ${sample.sampledTitle || 'Unknown title'}`}
                                    onClick={() => track && listEditMutation.mutate({ trackId: track.id, kind: 'sample', action: 'delete', id: sample.id })}
                                    disabled={listEditMutation.isPending}
                                    data-testid={`sample-remove-${sample.id}`}
                                  >
                                    <Trash2 size={12} aria-hidden="true" />
                                  </button>
                                </div>
                              </div>
                              <div className="mt-1 font-mono text-[11px] text-glow" data-testid={`sample-source-${sample.id}`}>
                                Source: {sample.source || 'unknown'}
                                {sample.confidence != null ? ` / confidence ${sample.confidence}` : ''}
                                {sample.provenanceId ? ` / provenance #${sample.provenanceId}` : ' / no provenance row'}
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                      {sampleDraft ? (
                        <div className="mt-2 rounded-[8px] border border-line bg-ground p-2.5" data-testid="sample-form">
                          <label className="label !mb-1" htmlFor="sample-title">Sampled title</label>
                          <input id="sample-title" className="field" value={sampleDraft.sampledTitle} maxLength={240} autoComplete="off" onChange={(event) => setSampleDraft((current) => (current ? { ...current, sampledTitle: event.target.value } : current))} placeholder="Title of the sampled song" data-testid="sample-title" />
                          <label className="label mt-2 !mb-1" htmlFor="sample-artist">Sampled artist</label>
                          <input id="sample-artist" className="field" value={sampleDraft.sampledArtist} maxLength={240} autoComplete="off" onChange={(event) => setSampleDraft((current) => (current ? { ...current, sampledArtist: event.target.value } : current))} placeholder="Artist of the sampled song" data-testid="sample-artist" />
                          <label className="label mt-2 !mb-1" htmlFor="sample-year">Sampled year (optional)</label>
                          <input id="sample-year" className="field" value={sampleDraft.sampledYear} inputMode="numeric" autoComplete="off" onChange={(event) => setSampleDraft((current) => (current ? { ...current, sampledYear: event.target.value } : current))} placeholder="Leave blank if unknown" data-testid="sample-year" />
                          <div className="mt-2 flex flex-wrap gap-2">
                            <button type="button" className="btn btn-primary btn-sm" onClick={saveSampleDraft} disabled={listEditMutation.isPending} data-testid="sample-save">
                              {listEditMutation.isPending ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : null}
                              Save sample
                            </button>
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSampleDraft(null)} disabled={listEditMutation.isPending} data-testid="sample-cancel">
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button type="button" className="btn btn-secondary btn-sm mt-2" onClick={() => setSampleDraft({ id: null, sampledTitle: '', sampledArtist: '', sampledYear: '' })} data-testid="sample-add">
                          <Plus size={13} aria-hidden="true" /> Add sample
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                <div data-testid="extra-musical">
                  <h4 className="label !mb-1">Musical attributes</h4>
                  <p className="text-[12px] leading-relaxed text-glow">
                    {extra.data.musical.bpm == null && !extra.data.musical.key && extra.data.musical.loudnessLufs == null
                      ? 'No BPM, key or loudness estimates yet. Estimates are labeled when they arrive.'
                      : 'Musical estimates are recorded for this track.'}
                  </p>
                </div>
                <div data-testid="extra-quality" className="sm:col-span-2 rounded-[12px] border border-line bg-ground p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="label !mb-0">Signal and quality</h4>
                    <div className="flex flex-wrap items-center gap-2">
                      {extra.data.quality ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => track && openQualityEvidence(track.id)}
                          data-testid="open-quality-evidence"
                        >
                          <Activity size={13} aria-hidden="true" />
                          Quality evidence
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => track && qualityMutation.mutate(track.id)}
                        disabled={qualityMutation.isPending}
                        data-testid="quality-analyze"
                      >
                        {qualityMutation.isPending ? <LoaderCircle size={13} className="spin" aria-hidden="true" /> : <Sparkles size={13} aria-hidden="true" />}
                        {qualityMutation.isPending ? 'Analyzing...' : extra.data.quality?.analyzedAt ? 'Analyze again' : 'Analyze audio'}
                      </button>
                    </div>
                  </div>
                  {(() => {
                    const quality = extra.data.quality;
                    const label = qualityLabelText(quality?.qualityLabel);
                    const facts = quality
                      ? [
                          quality.codec ? `Codec ${quality.codec.toUpperCase()}` : null,
                          quality.container ? `container ${quality.container.toUpperCase()}` : null,
                          quality.bitDepth ? `${quality.bitDepth}-bit` : null,
                          quality.sampleRate ? `${(quality.sampleRate / 1000).toFixed(quality.sampleRate % 1000 === 0 ? 0 : 1)} kHz` : null,
                          quality.bitrate ? `${Math.round(quality.bitrate / 1000)} kbps` : null,
                          quality.encoder ? `encoder ${quality.encoder}` : null,
                        ].filter(Boolean)
                      : [];
                    const evidence = quality?.qualityNotes || (quality && quality.qualityLabel !== 'unknown' ? null : null);
                    return (
                      <div className="mt-2 flex flex-col gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="inline-flex items-center rounded-full border border-line bg-raised px-2.5 py-0.5 text-[12px] font-semibold text-ink"
                            data-testid="quality-label"
                            data-label={quality?.qualityLabel || 'unknown'}
                          >
                            {label}
                          </span>
                          {quality ? (
                            <span className="text-[12px] text-glow" data-testid="quality-ceiling">
                              Source ceiling: {SOURCE_CEILING_TEXT[quality.sourceCeiling] || 'Unknown'}
                            </span>
                          ) : null}
                        </div>
                        {quality ? (
                          <>
                            <p className="text-[12px] leading-relaxed text-glow" data-testid="quality-evidence">
                              {evidence || (quality.qualityLabel === 'unknown'
                                ? 'Quality analysis is pending. Format and bitrate above are read from the file; no label is guessed.'
                                : 'Analysis is recorded for this track.')}
                            </p>
                            {quality.qualityLabel === 'lossless_container_unverified' ? (
                              <p className="text-[12px] leading-relaxed text-glow" data-testid="quality-inconclusive">
                                Evidence is not enough to call this lossless. Dark, lo-fi, vinyl and quiet audio can look like a transcode. Galaxy will not guess.
                              </p>
                            ) : null}
                            {facts.length > 0 ? (
                              <p className="font-mono text-[11px] leading-relaxed text-glow" data-testid="quality-facts">
                                {facts.join(' / ')}
                              </p>
                            ) : null}
                            <div className="grid gap-1 text-[12px] leading-relaxed text-glow sm:grid-cols-2">
                              <p data-testid="quality-spectral">
                                Spectrum: {quality.spectralConfidence
                                  ? quality.spectralConfidence === 'likely_transcode'
                                    ? 'likely transcode evidence'
                                    : quality.spectralConfidence
                                  : 'not measured'}
                                {quality.spectralCutoffHz != null ? ` / cutoff ${(quality.spectralCutoffHz / 1000).toFixed(1)} kHz` : ''}
                                {quality.spectralShelfDbPerKhz != null ? ` / shelf ${Number(quality.spectralShelfDbPerKhz).toFixed(0)} dB per kHz` : ''}
                              </p>
                              <p data-testid="quality-transformations">
                                Transformations: {quality.transformations.length > 0 ? quality.transformations.map((item) => item.replace(/_/g, ' ')).join(', ') : 'none recorded'}
                              </p>
                              <p data-testid="quality-analyzed">
                                {quality.analyzedAt ? `Analyzed ${quality.analyzedAt}` : 'Not analyzed yet'}
                              </p>
                              {quality.acquisitionSource ? <p>Acquisition: {String(quality.acquisitionSource).replace(/_/g, ' ')}</p> : null}
                            </div>
                            {quality.spectrogramFile ? (
                              <img
                                src={`/api/tracks/${track.id}/spectrogram?t=${encodeURIComponent(quality.analyzedAt || '')}`}
                                alt="Spectrogram thumbnail for this track"
                                className="mt-1 h-auto w-full max-w-[520px] rounded-[8px] border border-line"
                                data-testid="quality-spectrogram"
                              />
                            ) : null}
                          </>
                        ) : (
                          <p className="text-[12px] leading-relaxed text-glow" data-testid="quality-evidence">
                            Unknown. Quality analysis has not run for this track yet. Analyze reads codec facts with ffprobe and the spectrum with ffmpeg on this PC. If a tool is missing, the label stays Unknown and the reason shows here.
                          </p>
                        )}
                        {qualityMutation.isError ? (
                          <p className="text-[12px] text-ink" role="alert" data-testid="quality-error">
                            {describeError(qualityMutation.error, 'Quality analysis could not run for this track.')}
                          </p>
                        ) : null}
                      </div>
                    );
                  })()}
                </div>
                <div data-testid="extra-provenance">
                  <h4 className="label !mb-1">Provenance</h4>
                  <p className="text-[12px] leading-relaxed text-glow">
                    {extra.data.provenance.length === 0
                      ? 'No provenance records yet. Auto-filled fields will show their source and tier here.'
                      : `${extra.data.provenance.length} provenance records.`}
                  </p>
                  {!track?.coverUrl ? (
                    <p className="mt-1 text-[12px] leading-relaxed text-glow" data-testid="cover-generated-note">
                      Cover art: generated fallback. No cover file is stored for this track.
                    </p>
                  ) : null}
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
                  <h3 className="mt-1 text-[18px] font-semibold text-ink" data-testid="explain-field">{explainField.replace(/_/g, ' ')}</h3>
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
                    <div className="break-words whitespace-pre-line font-mono text-[16px] text-ink" data-testid="explain-value">
                      {formatExplainValue(activeExplain.value)}
                    </div>
                    <div className="mt-1 font-mono text-[12px] text-glow" data-testid="explain-tier">
                      Tier: {activeExplain.tier || 'none'}
                      {activeExplain.confidence != null ? ` / Confidence: ${activeExplain.confidence} / 100` : ''}
                    </div>
                  </div>
                  {activeExplain.sourceType === 'open_model_research' ? (
                    <div className="rounded-[8px] border border-line bg-raised px-3 py-2 text-[12px] leading-relaxed text-soft" data-testid="explain-research">
                      <span className="font-semibold text-ink">Research provenance: </span>
                      research candidate accepted by the user. This is model inference checked by the validator, not an official source.
                    </div>
                  ) : null}
                  <div>
                    <div className="label !mb-1">Source title</div>
                    <div className="text-ink" data-testid="explain-source">{activeExplain.sourceName || 'No source row yet'}{activeExplain.sourceType ? ` (${activeExplain.sourceType.replace(/_/g, ' ')})` : ''}</div>
                    {activeExplain.model ? (
                      <div className="mt-1 font-mono text-[12px] text-glow" data-testid="explain-model">Model: {activeExplain.model}</div>
                    ) : null}
                    {activeExplain.fixture ? (
                      <div className="mt-1 inline-flex rounded-[6px] border border-line bg-raised px-2 py-0.5 font-mono text-[11px] text-ink" data-testid="explain-fixture">
                        Fixture transcript (not live) / fixture run, not a live model
                      </div>
                    ) : null}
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
                  {completeness ? (
                    <div data-testid="explain-missing">
                      <div className="label !mb-1">Missing fields</div>
                      <p className="text-[13px] leading-relaxed text-ink">
                        {completeness.missing.length > 0
                          ? completeness.missing.map((item) => item.replace(/_/g, ' ')).join(', ')
                          : 'None. All core fields are present.'}
                      </p>
                      <p className="mt-0.5 text-[12px] leading-relaxed text-glow">Missing fields stay unknown until you confirm a value or a validator-checked citation.</p>
                    </div>
                  ) : null}
                  {activeExplain.reverted && activeExplain.reverted.length > 0 ? (
                    <div data-testid="explain-reverted-audit">
                      <div className="label !mb-1">Audit line: reverted value</div>
                      <ul className="flex flex-col gap-1 font-mono text-[12px] text-glow">
                        {activeExplain.reverted.map((item) => (
                          <li key={item.id}>
                            {item.value == null ? 'blank' : typeof item.value === 'object' ? JSON.stringify(item.value) : String(item.value)} / {item.sourceName || item.sourceType}
                            {item.sourceType === 'open_model_research' ? ' / open_model_research' : ''}
                            {item.tier ? ` / tier ${item.tier}` : ''}
                            {item.confidence != null ? ` / confidence ${item.confidence}` : ''}
                            {item.model ? ` / model ${item.model}` : ''}
                            {item.fixture ? ' / fixture (not live)' : ''}
                            {item.note ? ` / ${item.note}` : ''}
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
