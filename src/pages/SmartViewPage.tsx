import { useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, CircleDashed, Clock3, FileAudio, Heart, ListChecks, Play, Shuffle, TrendingUp } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { pluralize } from '../lib/format';
import { useLibrary } from '../lib/queries';
import { usePlayerStore } from '../lib/playerStore';
import { PageHeader, PageTransition } from '../components/Page';
import { TrackList } from '../components/TrackList';
import { EmptyState, ErrorState, LoadingState } from '../components/States';

const VIEW_ICONS: Record<string, typeof Heart> = {
  liked: Heart,
  'most-played': TrendingUp,
  'recently-added': Clock3,
  lossless: FileAudio,
  unplayed: CircleDashed,
  'needs-review': ListChecks,
};

export function SmartViewPage() {
  const { viewKey = '' } = useParams();
  const { data: library, isPending: libraryPending, isError: libraryError, error: libraryErrorObj, refetch } = useLibrary();
  const viewsQuery = useQuery({ queryKey: ['smart-views'], queryFn: api.smartViews, staleTime: 15_000 });
  const playTrack = usePlayerStore((state) => state.playTrack);

  const trackMap = useMemo(() => new Map((library?.tracks ?? []).map((track) => [track.id, track])), [library]);
  const view = viewsQuery.data?.views.find((entry) => entry.key === viewKey);
  const tracks = useMemo(
    () => (view ? view.trackIds.map((id) => trackMap.get(id)).filter((track): track is NonNullable<typeof track> => Boolean(track)) : []),
    [view, trackMap],
  );
  const contextIds = useMemo(() => tracks.map((track) => track.id), [tracks]);

  const playAll = (shuffle = false) => {
    if (tracks.length === 0 || !view) return;
    const ids = [...contextIds];
    if (shuffle) {
      for (let i = ids.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [ids[i], ids[j]] = [ids[j], ids[i]];
      }
    }
    playTrack(ids[0], ids, shuffle ? `${view.label} shuffled` : view.label);
  };

  if (libraryPending || viewsQuery.isPending) {
    return (
      <PageTransition>
        <LoadingState label="Loading smart view" />
      </PageTransition>
    );
  }

  if (libraryError || viewsQuery.isError) {
    return (
      <PageTransition>
        <ErrorState
          title="This smart view could not be loaded"
          message={libraryErrorObj instanceof ApiError ? libraryErrorObj.message : 'Your smart views could not be read.'}
          recovery="Make sure the app is still running, then try again."
          onRetry={() => {
            void refetch();
            void viewsQuery.refetch();
          }}
        />
      </PageTransition>
    );
  }

  if (!view) {
    return (
      <PageTransition>
        <EmptyState icon={Heart} title="View not found" description="That smart view does not exist. Smart views are built in and always ready." testId="smart-view-missing">
          <Link to="/" className="btn btn-primary">
            <ArrowLeft size={16} aria-hidden="true" />
            Back to library
          </Link>
        </EmptyState>
      </PageTransition>
    );
  }

  const Icon = VIEW_ICONS[view.key] || Heart;

  return (
    <PageTransition>
      <div className="mb-4">
        <Link to="/" className="btn btn-ghost btn-sm -ml-2 text-soft hover:text-ink">
          <ArrowLeft size={14} aria-hidden="true" />
          Back to library
        </Link>
      </div>
      <PageHeader
        eyebrow="Smart view"
        title={view.label}
        subtitle={
          <>
            {view.description}{' '}
            <span className="text-glow">Read-only list. Use the heart button in any track row to change Liked Songs.</span>
          </>
        }
        actions={
          tracks.length > 0 ? (
            <>
              <button type="button" className="btn btn-secondary" onClick={() => playAll(true)}>
                <Shuffle size={16} aria-hidden="true" />
                Shuffle
              </button>
              <button type="button" className="btn btn-primary" onClick={() => playAll(false)} data-testid="smart-view-play-all">
                <Play size={16} aria-hidden="true" />
                Play all
              </button>
            </>
          ) : null
        }
      />

      {tracks.length === 0 ? (
        <EmptyState
          icon={Icon}
          title={`${view.label} is empty`}
          description={`${view.description} Tracks that fit this view appear here on their own.`}
          testId="smart-view-empty"
        >
          <Link to="/" className="btn btn-primary">
            <ArrowLeft size={16} aria-hidden="true" />
            Browse library
          </Link>
        </EmptyState>
      ) : (
        <>
          <p className="mb-3 font-mono text-[12px] text-soft" data-testid="smart-view-count">
            {pluralize(tracks.length, 'track')}
          </p>
          <TrackList
            tracks={tracks}
            contextIds={contextIds}
            contextLabel={view.label}
            testId="smart-view-tracklist"
            ariaLabel={`${view.label} tracks`}
            showAlbum
            showArtwork
          />
        </>
      )}
    </PageTransition>
  );
}
