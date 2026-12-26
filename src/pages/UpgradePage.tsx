import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, Download, Heart, ListMusic, LoaderCircle, Play, ShieldCheck, TrendingUp } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { LIBRARY_KEY, STATS_KEY } from '../lib/queries';
import { formatClock } from '../lib/format';
import { useUiStore } from '../lib/uiStore';
import type { UpgradeCandidate, UpgradeQueueData } from '../lib/types';
import { PageHeader, PageTransition } from '../components/Page';
import { EmptyState, ErrorState, LoadingState } from '../components/States';
import { ReplaceTrackDialog } from '../components/ReplaceTrackDialog';

function apiMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return [error.message, error.recovery].filter(Boolean).join(' ');
  return fallback;
}

function SummaryCard({ label, value, hint }: { label: string; value: string | number; hint: string }) {
  return (
    <div className="panel min-w-0 px-4 py-3.5">
      <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-glow">{label}</div>
      <div className="mt-1 font-mono text-[24px] leading-none text-ink">{value}</div>
      <div className="mt-1.5 text-[12px] leading-relaxed text-glow">{hint}</div>
    </div>
  );
}

export function UpgradePage() {
  const queryClient = useQueryClient();
  const showToast = useUiStore((state) => state.showToast);
  const [replaceTarget, setReplaceTarget] = useState<UpgradeCandidate | null>(null);
  const [exporting, setExporting] = useState(false);

  const queue = useQuery<UpgradeQueueData>({
    queryKey: ['upgrade-queue'],
    queryFn: api.upgradeQueue,
    staleTime: 10_000,
  });

  const exportWishlist = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const { blob, filename } = await api.upgradeWishlistCsv();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.rel = 'noopener';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      showToast(`Wishlist CSV download started: ${filename}`, 'success');
    } catch (error) {
      showToast(apiMessage(error, 'The wishlist could not be exported. Try again.'), 'error');
    } finally {
      setExporting(false);
    }
  };

  const onReplaced = () => {
    void queryClient.invalidateQueries({ queryKey: ['upgrade-queue'] });
    void queryClient.invalidateQueries({ queryKey: ['storage-budget'] });
    void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
    void queryClient.invalidateQueries({ queryKey: STATS_KEY });
  };

  if (queue.isPending) {
    return (
      <PageTransition>
        <PageHeader eyebrow="Lossless quality" title="Upgrade queue" />
        <LoadingState label="Building the upgrade queue" />
      </PageTransition>
    );
  }

  if (queue.isError || !queue.data) {
    return (
      <PageTransition>
        <PageHeader eyebrow="Lossless quality" title="Upgrade queue" />
        <ErrorState
          title="The upgrade queue could not be loaded"
          message={queue.error instanceof ApiError ? queue.error.message : 'The upgrade queue could not be read.'}
          recovery={queue.error instanceof ApiError ? queue.error.recovery : 'Make sure the app is still running, then try again.'}
          onRetry={() => void queue.refetch()}
        />
      </PageTransition>
    );
  }

  const data = queue.data;
  const { summary } = data;

  return (
    <PageTransition>
      <PageHeader
        eyebrow="Lossless quality"
        title="Upgrade queue"
        subtitle="Candidates ranked by plays, liked state, suspect or lossy ceiling evidence, and missing Verified Lossless. Galaxy never downloads or converts a file on its own."
        actions={
          <>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void exportWishlist()}
              disabled={exporting || data.wishlist.rows.length === 0}
              data-testid="export-wishlist"
            >
              {exporting ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}
              {exporting ? 'Preparing CSV…' : 'Export wishlist CSV'}
            </button>
            <Link to="/add" className="btn btn-secondary" data-testid="upgrade-add-music-link">
              Add music
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </>
        }
      />

      <div className="flex flex-col gap-6">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="upgrade-summary">
          <SummaryCard label="Candidates" value={summary.candidates} hint={`of ${summary.totalTracks} tracks missing Verified Lossless`} />
          <SummaryCard label="Verified Lossless" value={summary.verifiedLossless} hint="Already verified, so not in the queue" />
          <SummaryCard label="With plays" value={summary.withPlays} hint={`${summary.liked} liked tracks in the queue`} />
          <SummaryCard label="Suspect or lossy ceiling" value={summary.suspectOrLossyCeiling} hint="Evidence of lossy ancestry or a permanent lossy source" />
        </div>

        <section className="panel px-5 py-5 sm:px-6" aria-labelledby="upgrade-how-heading" data-testid="upgrade-how">
          <div className="flex items-center gap-2 text-glow">
            <ShieldCheck size={18} aria-hidden="true" />
            <h2 className="section-title" id="upgrade-how-heading">
              How an upgrade works
            </h2>
          </div>
          <p className="mt-1.5 text-[14px] leading-relaxed text-glow">
            Buy or rip a lossless copy from Bandcamp, Qobuz, CD or the artist, then import it with Add music. Galaxy does not download, search or add
            tracks for you. Nothing is replaced until you confirm it.
          </p>
          <ol className="mt-3 grid gap-2 text-[13px] leading-relaxed text-ink sm:grid-cols-2">
            <li className="rounded-[8px] border border-line bg-ground px-3 py-2">
              <span className="font-mono text-glow">1 /</span> Import the better file through the existing Add music flow.
            </li>
            <li className="rounded-[8px] border border-line bg-ground px-3 py-2">
              <span className="font-mono text-glow">2 /</span> Match by fingerprint and duration, then metadata. A version or remaster mismatch is blocked and
              routed to the version graph.
            </li>
            <li className="rounded-[8px] border border-line bg-ground px-3 py-2">
              <span className="font-mono text-glow">3 /</span> Staged copy with checksum, then a pointer swap in one transaction. Plays, likes, playlists,
              notes, metadata and user edits stay.
            </li>
            <li className="rounded-[8px] border border-line bg-ground px-3 py-2">
              <span className="font-mono text-glow">4 /</span> The old asset goes to the archive folder. Undo restores it and the audit row records who did
              what and when.
            </li>
          </ol>
          <div className="mt-4 flex flex-col gap-2 border-t border-line pt-3 text-[12px] leading-relaxed text-glow sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-5" data-testid="upgrade-wishlist-fields">
            <span className="font-mono text-ink">Wishlist export columns: title, artist, ISRC, MusicBrainz ID</span>
            <span>Purchase from: {data.wishlist.purchaseFrom.join(', ')}</span>
            <span className="break-all font-mono text-glow">Archive folder: {data.archiveDir}</span>
          </div>
        </section>

        {data.candidates.length === 0 ? (
          <EmptyState
            icon={ShieldCheck}
            title="Nothing in the upgrade queue"
            description="Every track in your library is already Verified Lossless, or there are no tracks yet. Import some music to get started."
            testId="upgrade-empty"
          >
            <Link to="/add" className="btn btn-primary">
              Add music
            </Link>
          </EmptyState>
        ) : (
          <section aria-labelledby="upgrade-candidates-heading" data-testid="upgrade-candidates">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="section-title" id="upgrade-candidates-heading">
                Ranked candidates
              </h2>
              <span className="font-mono text-[12px] text-soft">{data.candidates.length} in queue</span>
            </div>
            <ol className="flex flex-col gap-3">
              {data.candidates.map((candidate) => (
                <li key={candidate.trackId} className="panel min-w-0 px-4 py-4 sm:px-5" data-testid={`upgrade-candidate-${candidate.trackId}`}>
                  <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-mono text-[12px] text-glow" data-testid={`upgrade-rank-${candidate.trackId}`}>
                          #{candidate.rank}
                        </span>
                        <h3 className="min-w-0 break-words text-[15px] font-semibold text-ink">{candidate.title}</h3>
                        <span className="rounded-full border border-line bg-raised px-2 py-0.5 text-[11px] font-semibold text-ink">
                          {candidate.labelText}
                        </span>
                      </div>
                      <div className="mt-1 break-words text-[13px] text-soft">
                        {candidate.artist}
                        {candidate.album ? ` / ${candidate.album}` : ''} / {candidate.format.toUpperCase()} / {formatClock(candidate.durationMs)}
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[12px] text-glow">
                        <span className="inline-flex items-center gap-1.5">
                          <Play size={13} aria-hidden="true" />
                          {candidate.plays} {candidate.plays === 1 ? 'play' : 'plays'}
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <Heart size={13} aria-hidden="true" fill={candidate.liked ? 'currentColor' : 'none'} />
                          {candidate.liked ? 'Liked' : 'Not liked'}
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <ListMusic size={13} aria-hidden="true" />
                          {candidate.playlistCount} {candidate.playlistCount === 1 ? 'playlist' : 'playlists'}
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <TrendingUp size={13} aria-hidden="true" />
                          Score {candidate.score}
                        </span>
                      </div>
                      <div className="mt-2 text-[12px] leading-relaxed text-ink" data-testid={`upgrade-reasons-${candidate.trackId}`}>
                        <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-glow">Why it is here: </span>
                        {candidate.reasons.join(' / ')}
                      </div>
                      {candidate.isrc || candidate.musicbrainzRecordingId ? (
                        <div className="mt-1 break-all font-mono text-[11px] text-glow">
                          {candidate.isrc ? `ISRC ${candidate.isrc}` : 'ISRC not set'}
                          {candidate.musicbrainzRecordingId ? ` / MusicBrainz ${candidate.musicbrainzRecordingId}` : ' / MusicBrainz ID not set'}
                        </div>
                      ) : (
                        <div className="mt-1 font-mono text-[11px] text-glow">ISRC and MusicBrainz ID not set</div>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-2 md:flex-col">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => setReplaceTarget(candidate)}
                        data-testid={`replace-track-${candidate.trackId}`}
                      >
                        Replace with better file
                      </button>
                      <Link to="/add" className="btn btn-ghost btn-sm">
                        Import a file first
                      </Link>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        )}

        {data.wishlist.rows.length > 0 ? (
          <section className="panel min-w-0 px-5 py-5 sm:px-6" aria-labelledby="wishlist-heading" data-testid="upgrade-wishlist">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-glow">
                <Download size={18} aria-hidden="true" />
                <h2 className="section-title" id="wishlist-heading">
                  Purchase wishlist
                </h2>
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void exportWishlist()} disabled={exporting} data-testid="export-wishlist-bottom">
                {exporting ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}
                Export CSV
              </button>
            </div>
            <p className="mt-1.5 text-[14px] leading-relaxed text-glow">{data.wishlist.note}</p>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[620px] border-collapse text-left text-[12px]">
                <thead>
                  <tr className="border-b border-line font-mono text-[11px] uppercase tracking-[0.06em] text-glow">
                    <th className="py-2 pr-3 font-medium">Title</th>
                    <th className="py-2 pr-3 font-medium">Artist</th>
                    <th className="py-2 pr-3 font-medium">ISRC</th>
                    <th className="py-2 pr-3 font-medium">MusicBrainz ID</th>
                    <th className="py-2 font-medium">Where to buy</th>
                  </tr>
                </thead>
                <tbody>
                  {data.wishlist.rows.map((row, index) => (
                    <tr key={`${row.title}-${row.artist}-${index}`} className="border-b border-line/70 align-top text-ink last:border-b-0">
                      <td className="break-words py-2 pr-3">{row.title}</td>
                      <td className="break-words py-2 pr-3">{row.artist}</td>
                      <td className="break-all py-2 pr-3 font-mono text-glow">{row.isrc || 'Not set'}</td>
                      <td className="break-all py-2 pr-3 font-mono text-glow">{row.musicbrainzRecordingId || 'Not set'}</td>
                      <td className="py-2 text-glow">{row.purchaseFrom.join(', ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        <div className="flex items-start gap-2 rounded-[10px] border border-line bg-ground px-4 py-3 text-[12px] leading-relaxed text-glow">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            No download expansion and no search-and-add in this slice. Galaxy only uses a better file after you import it yourself and confirm the
            replace. Never a silent delete: old files stay in the archive folder.
          </span>
        </div>
      </div>

      {replaceTarget ? (
        <ReplaceTrackDialog
          target={replaceTarget}
          onClose={() => setReplaceTarget(null)}
          onChanged={onReplaced}
        />
      ) : null}
    </PageTransition>
  );
}
