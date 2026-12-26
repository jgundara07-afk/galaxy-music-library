import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, CheckCircle2, LoaderCircle, Pencil, ShieldQuestion, X } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { LIBRARY_KEY, STATS_KEY, useLibrary } from '../lib/queries';
import { useUiStore } from '../lib/uiStore';
import type { MetadataReview, Track, TrackEditFields } from '../lib/types';
import { PageHeader, PageTransition } from '../components/Page';
import { Artwork } from '../components/Artwork';
import { BatchEditorDialog } from '../components/BatchEditorDialog';
import { EmptyState, ErrorState, LoadingState } from '../components/States';

const FIELD_ORDER: Array<{ key: string; label: string }> = [
  { key: 'title', label: 'Title' },
  { key: 'artist', label: 'Artist' },
  { key: 'albumArtist', label: 'Album artist' },
  { key: 'album', label: 'Album' },
  { key: 'trackNumber', label: 'Track no.' },
  { key: 'discNumber', label: 'Disc no.' },
  { key: 'year', label: 'Year' },
  { key: 'genre', label: 'Genre' },
  { key: 'release_status', label: 'Release status' },
  { key: 'version_type', label: 'Version' },
  { key: 'era', label: 'Era' },
  { key: 'explicit', label: 'Explicit' },
  { key: 'recorded_date', label: 'Recorded date' },
  { key: 'leaked_date', label: 'Leaked date' },
  { key: 'released_date', label: 'Released date' },
  { key: 'uploaded_date', label: 'Uploaded date' },
  { key: 'language', label: 'Language' },
];

function describeError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return [error.message, error.recovery].filter(Boolean).join(' ');
  return fallback;
}

function showValue(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return 'blank';
  return String(value);
}

function trackValue(track: Track | undefined, key: string): string | number | null {
  if (!track) return null;
  switch (key) {
    case 'title':
      return track.title;
    case 'artist':
      return track.artist;
    case 'albumArtist':
      return track.albumArtist || track.artist;
    case 'album':
      return track.album ?? null;
    case 'trackNumber':
      return track.trackNumber ?? null;
    case 'discNumber':
      return track.discNumber ?? null;
    case 'year':
      return track.year ?? null;
    case 'genre':
      return track.genre ?? null;
    default:
      return null;
  }
}

function ReviewDiff({ review, track }: { review: MetadataReview; track?: Track }) {
  const currentValues = review.current as Record<string, unknown>;
  const candidateValues = review.candidate as Record<string, unknown>;
  const rows = FIELD_ORDER.filter(({ key }) => candidateValues[key] !== undefined)
    .map(({ key, label }) => {
      const from = currentValues[key] !== undefined && currentValues[key] !== null && currentValues[key] !== '' ? (currentValues[key] as string | number) : trackValue(track, key);
      const to = candidateValues[key] as string | number | null | undefined;
      if ((to ?? null) === (from ?? null)) return null;
      const source = (review.candidates || []).find((entry) => !entry.rejected && (entry.field === key || entry.field === '*'));
      return { key, label, from, to, source };
    })
    .filter(Boolean) as Array<{ key: string; label: string; from: string | number | null | undefined; to: string | number | null | undefined; source?: MetadataReview['candidates'][number] }>;
  if (rows.length === 0) {
    const conflict = review.kind === 'enrichment-date-conflict';
    return (
      <p className="mt-2 text-[12px] text-glow">
        {conflict
          ? 'Sources disagree on this value. Nothing is chosen here. Reject to keep the current value, or Edit to set it yourself.'
          : review.kind === 'enrichment'
            ? 'Review the citations below. Accept to confirm, or Edit to change the fields yourself.'
            : review.kind === 'research'
              ? 'Research candidate only. Model fields never auto-apply. Review the checked citations below, then accept or reject.'
              : 'No field changes. Accept to confirm the current tags are right.'}
      </p>
    );
  }
  return (
    <dl className="mt-2 grid gap-x-4 gap-y-1 text-[14px] sm:grid-cols-[140px_minmax(0,1fr)]">
      {rows.map((row) => (
        <div key={row.key} className="contents">
          <dt className="font-mono text-[12px] text-glow">{row.label}</dt>
          <dd className="min-w-0 text-ink">
            <span className="text-soft line-through">{showValue(row.from)}</span> <span aria-hidden="true" className="px-1 text-glow">→</span>{' '}
            <span className="font-semibold">{showValue(row.to)}</span>
            {row.source && (row.source.source || row.source.sourceName || row.source.url) ? (
              <div className="mt-0.5 text-[12px] text-glow" data-testid={`review-field-source-${row.key}`}>
                Source: {row.source.source || row.source.sourceName || row.source.url}
                {row.source.model ? ` / model ${row.source.model}` : ''}
                {row.source.fixture ? ' / fixture (not live)' : ''}
                {row.source.url ? ` / ${row.source.url}` : ''}
              </div>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ReviewPage() {
  const queryClient = useQueryClient();
  const { data: library, isPending: libraryPending, isError: libraryError, error: libraryErrorObj, refetch: refetchLibrary } = useLibrary();
  const reviewsQuery = useQuery({ queryKey: ['reviews'], queryFn: () => api.reviews('pending') });
  const openEditor = useUiStore((state) => state.openEditor);
  const showToast = useUiStore((state) => state.showToast);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pending = reviewsQuery.data?.reviews ?? [];
  const tracksById = useMemo(() => new Map((library?.tracks ?? []).map((track) => [track.id, track])), [library]);
  const autoAcceptable = pending.filter((review) => review.kind === 'import' && review.confidence > 90);
  const batchIds = useMemo(() => [...new Set(pending.filter((review) => review.kind === 'import').map((review) => review.trackId))], [pending]);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['reviews'] });
    void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
    void queryClient.invalidateQueries({ queryKey: STATS_KEY });
  };

  const acceptMutation = useMutation({
    mutationFn: (reviewId: number) => api.acceptReview(reviewId),
    onMutate: (reviewId) => {
      setBusyId(reviewId);
      setError(null);
    },
    onSuccess: (result) => {
      refresh();
      if (result.review?.kind === 'research') {
        showToast(`Research candidate accepted: “${result.track?.title || 'track'}” written with research provenance (not official). Revert is in the track explain drawer.`, 'success');
      } else {
        showToast(result.track ? `Accepted: “${result.track.title}” updated and cleared from review.` : 'Suggestion accepted.', 'success');
      }
    },
    onError: (err: unknown) => setError(describeError(err, 'That suggestion could not be applied. Try again.')),
    onSettled: () => setBusyId(null),
  });

  const rejectMutation = useMutation({
    mutationFn: (reviewId: number) => api.rejectReview(reviewId),
    onMutate: (reviewId) => {
      setBusyId(reviewId);
      setError(null);
    },
    onSuccess: (result) => {
      refresh();
      showToast(result.review?.kind === 'research' ? 'Research candidate rejected and cleared. The track stayed as it was.' : 'Kept the current tags. The item left the review queue.', 'info');
    },
    onError: (err: unknown) => setError(describeError(err, 'That item could not be dismissed. Try again.')),
    onSettled: () => setBusyId(null),
  });

  const acceptAboveMutation = useMutation({
    mutationFn: () => api.acceptReviewsAbove(90),
    onSuccess: (data) => {
      refresh();
      showToast(`Accepted ${data.accepted} ${data.accepted === 1 ? 'suggestion' : 'suggestions'} above 90 confidence.`, data.failed.length === 0 ? 'success' : 'error');
      if (data.failed.length > 0) setError(`${data.failed.length} could not be applied: ${data.failed[0].error}`);
    },
    onError: (err: unknown) => setError(describeError(err, 'The suggestions could not be applied. Try again.')),
  });

  const anyBusy = busyId !== null || acceptAboveMutation.isPending;

  return (
    <PageTransition>
      <PageHeader
        eyebrow="Smart metadata"
        title="Review queue"
                  subtitle={
            pending.length > 0
              ? `${pending.length} ${pending.length === 1 ? 'item needs' : 'items need'} a quick decision. Candidates carry their citations. Nothing is applied until you accept.`
              : 'Confirm or correct tags from inbox imports and enrichment suggestions.'
          }
        actions={
          pending.length > 0 ? (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => acceptAboveMutation.mutate()}
                disabled={anyBusy || autoAcceptable.length === 0}
                title={autoAcceptable.length === 0 ? 'No pending suggestion is above 90 confidence' : undefined}
                data-testid="accept-above-90"
              >
                {acceptAboveMutation.isPending ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}
                Accept above 90{autoAcceptable.length > 0 ? ` (${autoAcceptable.length})` : ''}
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setBatchOpen(true)} disabled={anyBusy} data-testid="open-batch-editor">
                <Pencil size={16} aria-hidden="true" />
                Batch edit
              </button>
            </>
          ) : null
        }
      />

      {error ? (
        <div className="mb-4 flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2.5 text-[14px] text-rose" role="alert" data-testid="review-error">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      ) : null}

      {libraryPending || reviewsQuery.isPending ? (
        <LoadingState label="Loading the review queue" />
      ) : libraryError || reviewsQuery.isError ? (
        <ErrorState
          title="The review queue could not be loaded"
          message={libraryErrorObj instanceof ApiError ? libraryErrorObj.message : 'Your pending reviews could not be read.'}
          recovery="Make sure the app is still running, then try again."
          onRetry={() => {
            void refetchLibrary();
            void reviewsQuery.refetch();
          }}
        />
      ) : pending.length === 0 ? (
        <EmptyState
          icon={CheckCircle2}
          title="Nothing to review"
          description="Imports with missing or uncertain tags wait here for your decision. Add files to your inbox or import from this PC, and new items will appear here."
          testId="review-empty-state"
        />
      ) : (
        <div className="flex flex-col gap-3" data-testid="review-list">
          {pending.map((review) => {
            const track = tracksById.get(review.trackId);
            const busy = busyId === review.id;
            const isDuplicate = review.kind === 'duplicate';
            const acceptedCitations = (review.candidates || []).filter((candidate) => !candidate.rejected);
            const rejectedProposals = (review.candidates || []).filter((candidate) => candidate.rejected);
            const confidenceTone = review.confidence >= 90 ? 'badge badge-tyrian' : 'badge badge-glow';
            return (
              <article key={review.id} className="panel px-4 py-4 sm:px-5" data-testid={`review-card-${review.id}`}>
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                  <Artwork
                    src={track?.thumbUrl || track?.coverUrl || null}
                    alt={track ? `${track.album || track.title} cover` : 'Track cover'}
                    className="h-14 w-14 shrink-0"
                    rounded="control"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-[16px] font-semibold leading-snug text-ink">{review.candidate.title || track?.title || 'Unknown track'}</h2>
                      <span className={confidenceTone} title="Confidence score out of 100">
                        {isDuplicate ? 'Possible duplicate' : `Confidence ${review.confidence}`}
                      </span>
                      {review.kind === 'research' ? (
                        <span className="badge badge-glow" data-testid={`research-badge-${review.id}`}>
                          Research candidate / not applied
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-0.5 text-[14px] text-soft">
                      {(review.candidate.artist || track?.artist || 'Unknown artist')}
                      {review.candidate.album ? ` / ${review.candidate.album}` : track?.album ? ` / ${track.album}` : ''}
                    </div>
                    {track ? (
                      <div className="mt-1 font-mono text-[12px] break-all text-glow">
                        {track.originalName || 'Managed copy'}
                        {track.format ? ` / ${track.format.toUpperCase()}` : ''}
                      </div>
                    ) : null}

                    {isDuplicate ? (
                      <p className="mt-2 flex items-start gap-2 text-[14px] text-ink">
                        <ShieldQuestion size={16} className="mt-0.5 shrink-0 text-glow" aria-hidden="true" />
                        <span>
                          {review.candidates[0]?.note || 'Another track in your library has the same title, artist, and length.'} Nothing is deleted
                          automatically. Keep both if they are different releases.
                        </span>
                      </p>
                    ) : (
                      <ReviewDiff review={review} track={track} />
                    )}

                    {!isDuplicate && review.candidates.some((candidate) => candidate.title) ? (
                      <p className="mt-1.5 text-[12px] text-glow">
                        Stored matches: {review.candidates[0].title} / {review.candidates[0].artist}
                        {review.candidates[0].score != null ? ` (score ${review.candidates[0].score})` : ''}
                      </p>
                    ) : null}
                    {!isDuplicate && acceptedCitations.some((candidate) => candidate.source || candidate.quote || candidate.url) ? (
                      <div className="mt-3 flex flex-col gap-2" data-testid={`review-citations-${review.id}`}>
                        <div className="label !mb-0">Citations</div>
                        {acceptedCitations.map((candidate, index) => (
                          <div key={`${candidate.url || candidate.source || 'citation'}-${index}`} className="rounded-[8px] border border-line bg-ground px-3 py-2 text-[12px] leading-relaxed">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="font-semibold text-ink">
                                {candidate.source || candidate.sourceType || 'Source'}
                                {candidate.sourceType === 'open_model_research' ? ' / open_model_research' : ''}
                                {candidate.evidenceTier || candidate.tier ? ` / tier ${candidate.evidenceTier || candidate.tier}` : ''}
                                {candidate.model ? ` / model ${candidate.model}` : ''}
                                {candidate.fixture ? ' / fixture (not live)' : ''}
                              </span>
                              {candidate.field ? <span className="font-mono text-glow">{candidate.field.replace(/_/g, ' ')}</span> : null}
                              {candidate.value !== undefined ? (
                                <span className="font-mono text-ink">
                                  {candidate.value == null ? 'blank' : typeof candidate.value === 'object' ? JSON.stringify(candidate.value) : String(candidate.value)}
                                </span>
                              ) : null}
                              {candidate.confidence != null ? <span className="font-mono text-glow">confidence {candidate.confidence}</span> : null}
                            </div>
                            {candidate.quote ? <p className="mt-1 text-soft">“{candidate.quote}”</p> : null}
                            {candidate.url ? (
                              <a className="mt-1 block break-all font-mono text-glow underline underline-offset-2" href={candidate.url} target="_blank" rel="noreferrer noopener">
                                {candidate.url}
                              </a>
                            ) : null}
                            {candidate.retrievedAt ? <div className="mt-1 font-mono text-glow">Retrieved: {candidate.retrievedAt}</div> : null}
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {rejectedProposals.length > 0 ? (
                      <div className="mt-3 flex flex-col gap-2" data-testid={`review-rejected-${review.id}`}>
                        <div className="label !mb-0">Rejected proposals (not applied)</div>
                        {rejectedProposals.map((candidate, index) => (
                          <div key={`rejected-${candidate.field || 'field'}-${index}`} className="rounded-[8px] border border-line bg-ground px-3 py-2 text-[12px] leading-relaxed">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="font-mono text-glow">{candidate.field ? candidate.field.replace(/_/g, ' ') : 'output'}</span>
                              <span className="font-mono text-ink">
                                {candidate.value == null ? 'blank' : typeof candidate.value === 'object' ? JSON.stringify(candidate.value) : String(candidate.value)}
                              </span>
                            </div>
                            <p className="mt-1 text-soft">Reason: {candidate.reason || 'rejected_by_validator'}. The validator rejected this proposal, so it was not applied and the track row is unchanged.</p>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-col sm:items-stretch">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => acceptMutation.mutate(review.id)}
                      disabled={anyBusy || !track}
                      data-testid={`review-accept-${review.id}`}
                    >
                      {busy ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
                      {isDuplicate ? 'Keep both' : 'Accept'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => rejectMutation.mutate(review.id)}
                      disabled={anyBusy}
                      data-testid={`review-reject-${review.id}`}
                    >
                      {busy ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <X size={14} aria-hidden="true" />}
                      {isDuplicate ? 'Dismiss' : 'Reject'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => track && openEditor(track.id)}
                      disabled={anyBusy || !track}
                      data-testid={`review-edit-${review.id}`}
                    >
                      <Pencil size={14} aria-hidden="true" />
                      Edit
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <BatchEditorDialog open={batchOpen} onOpenChange={setBatchOpen} initialTrackIds={batchIds} />
    </PageTransition>
  );
}
