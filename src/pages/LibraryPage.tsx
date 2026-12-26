import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowRight,
  CircleDashed,
  Clock3,
  Disc3,
  FileAudio,
  FolderPlus,
  Heart,
  ListChecks,
  Pencil,
  Search,
  Shuffle,
  TrendingUp,
  WifiOff,
  X,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { pluralize } from '../lib/format';
import { useLibrary, useStats } from '../lib/queries';
import { useOnlineStatus } from '../lib/pwa';
import { normalizeSearchText } from '../lib/search';
import { filterTracks, sortTracks, TRACK_FILTER_LABELS, TRACK_SORT_LABELS } from '../lib/sort';
import { filterTracksByQuality, isLosslessOnlyLabel, isVerifiedOnlyLabel } from '../lib/quality';
import type { Track, TrackFilter, TrackSort } from '../lib/types';
import { usePlayerStore } from '../lib/playerStore';
import { PageHeader, PageTransition } from '../components/Page';
import { TrackList } from '../components/TrackList';
import { BatchEditorDialog } from '../components/BatchEditorDialog';
import { SearchAddPanel } from '../components/SearchAddPanel';
import { EmptyState, ErrorState, LibrarySkeleton } from '../components/States';

const FILTERS: TrackFilter[] = ['all', 'review', 'local', 'links'];
const SORTS: TrackSort[] = ['recent', 'title', 'artist', 'album', 'duration', 'plays'];
const SMART_VIEW_ICONS: Record<string, typeof Heart> = {
  liked: Heart,
  'most-played': TrendingUp,
  'recently-added': Clock3,
  lossless: FileAudio,
  unplayed: CircleDashed,
  'needs-review': ListChecks,
};

function matchesQuery(track: Track, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const haystack = normalizeSearchText(`${track.title} ${track.artist} ${track.album || ''} ${track.genre || ''}`);
  return tokens.every((token) => haystack.includes(token));
}

export function LibraryPage() {
  const { data: library, isPending, isError, error, refetch } = useLibrary();
  const { data: stats } = useStats();
  const online = useOnlineStatus();
  const [searchParams, setSearchParams] = useSearchParams();
  const playTrack = usePlayerStore((state) => state.playTrack);
  const [batchOpen, setBatchOpen] = useState(false);
  const smartViewsQuery = useQuery({ queryKey: ['smart-views'], queryFn: api.smartViews, staleTime: 15_000 });
  const smartViews = smartViewsQuery.data?.views ?? [];

  const rawQ = searchParams.get('q') ?? '';
  const rawFilter = searchParams.get('filter');
  const rawSort = searchParams.get('sort');
  const filter: TrackFilter = FILTERS.includes(rawFilter as TrackFilter) ? (rawFilter as TrackFilter) : 'all';
  const sort: TrackSort = SORTS.includes(rawSort as TrackSort) ? (rawSort as TrackSort) : 'recent';
  const losslessOnly = searchParams.get('lossless') === '1';
  const verifiedOnly = searchParams.get('verified') === '1';

  const updateParam = (key: string, value: string, fallback?: string) => {
    const next = new URLSearchParams(searchParams);
    if (!value || (fallback !== undefined && value === fallback)) next.delete(key);
    else next.set(key, value);
    setSearchParams(next, { replace: true });
  };

  const tracks = library?.tracks ?? [];
  const albums = library?.albums ?? [];
  const artists = library?.artists ?? [];

  const playCounts = useMemo(() => {
    const map = new Map<number, number>();
    stats?.topTracks.forEach((item) => map.set(item.trackId, item.plays));
    return map;
  }, [stats]);

  const counts = useMemo(
    () => ({
      all: tracks.length,
      review: tracks.filter((track) => track.needsReview).length,
      local: tracks.filter((track) => track.sourceType === 'local').length,
      links: tracks.filter((track) => track.sourceType === 'youtube').length,
    }),
    [tracks],
  );

  const qualityCounts = useMemo(
    () => ({
      lossless: tracks.filter((track) => isLosslessOnlyLabel(track.qualityLabel)).length,
      verified: tracks.filter((track) => isVerifiedOnlyLabel(track.qualityLabel)).length,
    }),
    [tracks],
  );

  const queryTokens = useMemo(() => normalizeSearchText(rawQ).split(' ').filter(Boolean), [rawQ]);

  const visibleTracks = useMemo(() => {
    const byFilter = filterTracks(tracks, filter);
    const byQuality = filterTracksByQuality(byFilter, { losslessOnly, verifiedOnly });
    const byQuery = byQuality.filter((track) => matchesQuery(track, queryTokens));
    return sortTracks(byQuery, sort, playCounts);
  }, [tracks, filter, losslessOnly, verifiedOnly, queryTokens, sort, playCounts]);

  const contextIds = useMemo(() => visibleTracks.map((track) => track.id), [visibleTracks]);
  const qualityNarrowed = losslessOnly || verifiedOnly;
  const isNarrowed = queryTokens.length > 0 || filter !== 'all' || qualityNarrowed;
  const qualityLabel = losslessOnly && verifiedOnly ? 'Lossless and verified only' : losslessOnly ? 'Lossless only' : verifiedOnly ? 'Verified only' : null;
  const contextLabel = queryTokens.length > 0 ? 'Search results' : qualityLabel || (filter === 'all' ? 'Library' : TRACK_FILTER_LABELS[filter]);

  const clearFilters = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('q');
    next.delete('filter');
    next.delete('lossless');
    next.delete('verified');
    setSearchParams(next, { replace: true });
  };

  const shuffleAll = () => {
    if (visibleTracks.length === 0) return;
    const ids = visibleTracks.map((track) => track.id);
    for (let i = ids.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    playTrack(ids[0], ids, `${contextLabel} shuffled`);
  };

  const errorMessage = error instanceof ApiError ? error.message : 'Your library could not be loaded.';
  const errorRecovery = error instanceof ApiError ? error.recovery : 'Make sure the app is still running, then try again.';

  return (
    <PageTransition>
      <PageHeader
        eyebrow="Your collection"
        title="Library"
        subtitle={
          tracks.length > 0 ? (
            <span>
              {pluralize(tracks.length, 'track')} <span className="px-1.5 text-soft">/</span>{' '}
              {pluralize(albums.length, 'album')} <span className="px-1.5 text-soft">/</span>{' '}
              {pluralize(artists.length, 'artist')}
            </span>
          ) : (
            'Everything you import lands here.'
          )
        }
        actions={
          tracks.length > 0 ? (
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setBatchOpen(true)} data-testid="open-batch-edit">
                <Pencil size={16} aria-hidden="true" />
                Batch edit
              </button>
              <button type="button" className="btn btn-secondary" onClick={shuffleAll}>
                <Shuffle size={16} aria-hidden="true" />
                Shuffle
              </button>
              <Link to="/add" className="btn btn-primary">
                <FolderPlus size={16} aria-hidden="true" />
                Add music
              </Link>
            </>
          ) : null
        }
      />

      {isPending ? (
        <LibrarySkeleton />
      ) : isError ? (
        !online ? (
          <EmptyState
            icon={WifiOff}
            title="Offline and no cached library yet"
            description="No cached library is saved on this device. Connect to load your library. Galaxy will not show an empty library that looks real."
            testId="library-offline-empty-state"
          >
            <button type="button" className="btn btn-secondary" onClick={() => void refetch()}>
              Try again
            </button>
          </EmptyState>
        ) : (
          <ErrorState title="Your library could not be loaded" message={errorMessage} recovery={errorRecovery} onRetry={() => void refetch()} />
        )
      ) : tracks.length === 0 ? (
        <EmptyState
          icon={Disc3}
          title="Your galaxy is quiet"
          description="Add audio files from this PC, or import a single YouTube link you have permission to use. Everything is copied into your own library and stays on this device."
          testId="library-empty-state"
        >
          <Link to="/add" className="btn btn-primary">
            <FolderPlus size={16} aria-hidden="true" />
            Add your first tracks
          </Link>
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-4">
          {counts.review > 0 && filter !== 'review' ? (
            <div className="review-callout flex flex-wrap items-center justify-between gap-3 px-4 py-3" role="status">
              <div className="flex items-start gap-3">
                <AlertCircle size={18} className="mt-0.5 shrink-0 text-glow" aria-hidden="true" />
                <div className="text-[14px] text-ink">
                  <span className="font-semibold">
                    {counts.review === 1 ? '1 track needs' : `${counts.review} tracks need`} a metadata check.
                  </span>{' '}
                  <span className="text-glow">Missing or uncertain tags are flagged so you can confirm them.</span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => updateParam('filter', 'review', 'all')}>
                  Show flagged
                  <ArrowRight size={14} aria-hidden="true" />
                </button>
                <Link to="/review" className="btn btn-secondary btn-sm" data-testid="open-review-queue">
                  Review queue
                </Link>
              </div>
            </div>
          ) : null}

          <div className="flex flex-col gap-3">
            <div className="relative">
              <Search size={17} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-soft" aria-hidden="true" />
              <input
                id="library-search-input"
                type="search"
                className="field pl-10 pr-20"
                placeholder="Filter by title, artist, or album"
                value={rawQ}
                onChange={(event) => updateParam('q', event.target.value)}
                aria-label="Filter library tracks"
                autoComplete="off"
                spellCheck={false}
                data-testid="library-filter-input"
              />
              <div className="absolute right-3 top-1/2 flex -translate-y-1/2 items-center gap-2">
                {rawQ ? (
                  <button
                    type="button"
                    className="icon-btn h-7 w-7"
                    onClick={() => updateParam('q', '')}
                    aria-label="Clear track filter"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                ) : (
                  <kbd aria-hidden="true">/</kbd>
                )}
              </div>
            </div>

            {smartViews.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Smart views" data-testid="smart-view-chips">
                <span className="mr-1 font-mono text-[12px] uppercase tracking-[0.08em] text-soft">Smart views</span>
                {smartViews.map((view) => {
                  const Icon = SMART_VIEW_ICONS[view.key] || Heart;
                  return (
                    <Link key={view.key} to={`/views/${view.key}`} className="chip" data-testid={`smart-view-${view.key}`}>
                      <Icon size={13} aria-hidden="true" className="text-glow" />
                      {view.label}
                      <span className="chip-count">{view.count}</span>
                    </Link>
                  );
                })}
              </div>
            ) : null}

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter tracks">
                {FILTERS.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className="chip"
                    aria-pressed={filter === item}
                    onClick={() => updateParam('filter', item, 'all')}
                    data-testid={`filter-${item}`}
                  >
                    {TRACK_FILTER_LABELS[item]}
                    <span className="chip-count">{counts[item]}</span>
                  </button>
                ))}
                <span className="mx-1 h-5 w-px bg-line" aria-hidden="true" />
                <button
                  type="button"
                  className="chip"
                  aria-pressed={losslessOnly}
                  onClick={() => updateParam('lossless', losslessOnly ? '' : '1')}
                  data-testid="quality-filter-lossless"
                >
                  Lossless only
                  <span className="chip-count">{qualityCounts.lossless}</span>
                </button>
                <button
                  type="button"
                  className="chip"
                  aria-pressed={verifiedOnly}
                  onClick={() => updateParam('verified', verifiedOnly ? '' : '1')}
                  data-testid="quality-filter-verified"
                >
                  Verified only
                  <span className="chip-count">{qualityCounts.verified}</span>
                </button>
              </div>
              <div className="flex items-center gap-2">
                <label htmlFor="library-sort" className="font-mono text-[12px] uppercase tracking-[0.08em] text-soft">
                  Sort
                </label>
                <div className="relative">
                  <select
                    id="library-sort"
                    className="field h-9 w-[190px] text-[14px]"
                    value={sort}
                    onChange={(event) => updateParam('sort', event.target.value, 'recent')}
                    data-testid="library-sort"
                  >
                    {SORTS.map((item) => (
                      <option key={item} value={item}>
                        {TRACK_SORT_LABELS[item]}
                      </option>
                    ))}
                  </select>
                  <svg
                    viewBox="0 0 12 12"
                    className="pointer-events-none absolute right-3 top-1/2 h-3 w-3 -translate-y-1/2 text-glow"
                    aria-hidden="true"
                  >
                    <path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2" aria-live="polite">
            <p className="font-mono text-[12px] text-soft" data-testid="library-count">
              {isNarrowed ? `Showing ${visibleTracks.length} of ${tracks.length} tracks` : `${tracks.length} tracks`}
            </p>
            {isNarrowed ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>
                <X size={14} aria-hidden="true" />
                Clear filters
              </button>
            ) : null}
          </div>

          <TrackList
            tracks={visibleTracks}
            contextIds={contextIds}
            contextLabel={contextLabel}
            showAlbum
            showArtwork
            testId="library-tracklist"
            ariaLabel="Library tracks"
            emptyState={
              <EmptyState
                icon={Search}
                title="No tracks match"
                description={
                  rawQ.trim()
                    ? `Nothing in this view matches “${rawQ.trim()}”. Try a different title, artist, or album, or clear the filters.`
                    : qualityNarrowed
                      ? 'No tracks match these quality filters. Unknown tracks stay out of Lossless only until analysis runs. Clear the filters to see your whole library.'
                      : 'No tracks are in this view yet. Clear the filters to see your whole library.'
                }
                compact
              >
                <button type="button" className="btn btn-secondary" onClick={clearFilters}>
                  Clear filters
                </button>
              </EmptyState>
            }
          />
        </div>
      )}
      <BatchEditorDialog open={batchOpen} onOpenChange={setBatchOpen} initialTrackIds={visibleTracks.map((track) => track.id)} />
      <SearchAddPanel />
    </PageTransition>
  );
}
