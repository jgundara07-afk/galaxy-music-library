import { useDeferredValue, useEffect, useMemo, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { FolderPlus, ListMusic, Search, SearchX, X } from 'lucide-react';
import { ApiError } from '../lib/api';
import { pluralize } from '../lib/format';
import { useLibrary } from '../lib/queries';
import { createSearchIndex, runSearch } from '../lib/search';
import { AlbumCard, PageHeader, PageTransition } from '../components/Page';
import { Artwork } from '../components/Artwork';
import { TrackList } from '../components/TrackList';
import { EmptyState, ErrorState, LoadingState, SectionHeading } from '../components/States';

export function SearchPage() {
  const { data: library, isPending, isError, error, refetch } = useLibrary();
  const [searchParams, setSearchParams] = useSearchParams();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const query = searchParams.get('q') ?? '';
  const deferredQuery = useDeferredValue(query);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const setQuery = (value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set('q', value);
    else next.delete('q');
    setSearchParams(next, { replace: true });
  };

  const index = useMemo(
    () => (library ? createSearchIndex({ tracks: library.tracks, albums: library.albums, playlists: library.playlists }) : null),
    [library],
  );
  const results = useMemo(() => (index ? runSearch(index, deferredQuery) : null), [index, deferredQuery]);

  const suggestions = useMemo(() => {
    if (!library) return [];
    const seen = new Set<string>();
    const picks: string[] = [];
    const push = (value: string | null | undefined) => {
      const clean = (value || '').trim();
      const key = clean.toLowerCase();
      if (!clean || seen.has(key)) return;
      seen.add(key);
      picks.push(clean);
    };
    [...library.artists].sort((a, b) => b.trackCount - a.trackCount).forEach((artist) => push(artist.name));
    library.albums.slice(0, 3).forEach((album) => push(album.title));
    library.tracks.slice(0, 6).forEach((track) => {
      if (track.genre) push(track.genre);
    });
    return picks.slice(0, 6);
  }, [library]);

  const trimmed = deferredQuery.trim();
  const trackIds = useMemo(() => results?.tracks.map((track) => track.id) ?? [], [results]);
  const trackMap = useMemo(() => new Map((library?.tracks ?? []).map((track) => [track.id, track])), [library]);

  const libraryEmpty = Boolean(library && library.tracks.length === 0 && library.playlists.length === 0);

  return (
    <PageTransition>
      <PageHeader eyebrow="Find anything" title="Search" subtitle="Search across your tracks, albums, and playlists. Results update as you type." />

      <div role="search" className="mb-6">
        <label htmlFor="search-input" className="sr-only">
          Search your library
        </label>
        <div className="relative">
          <Search size={20} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-soft" aria-hidden="true" />
          <input
            ref={inputRef}
            id="search-input"
            type="search"
            className="field h-12 rounded-[12px] pl-12 pr-24 text-[14px]"
            placeholder="Search titles, artists, albums, playlists"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                if (query) setQuery('');
                else inputRef.current?.blur();
              }
            }}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            data-testid="search-input"
          />
          <div className="absolute right-3 top-1/2 flex -translate-y-1/2 items-center gap-2">
            {query ? (
              <button type="button" className="icon-btn h-8 w-8" onClick={() => { setQuery(''); inputRef.current?.focus(); }} aria-label="Clear search" data-testid="search-clear">
                <X size={16} aria-hidden="true" />
              </button>
            ) : (
              <kbd aria-hidden="true">/</kbd>
            )}
          </div>
        </div>
      </div>

      {isPending ? (
        <LoadingState label="Loading your library" />
      ) : isError ? (
        <ErrorState
          title="Search is not available yet"
          message={error instanceof ApiError ? error.message : 'Your library could not be loaded.'}
          recovery={error instanceof ApiError ? error.recovery : 'Make sure the app is still running, then try again.'}
          onRetry={() => void refetch()}
        />
      ) : libraryEmpty ? (
        <EmptyState
          icon={SearchX}
          title="Nothing to search yet"
          description="Once you add music, you can search it here by title, artist, album, or playlist."
          testId="search-empty-state"
        >
          <Link to="/add" className="btn btn-primary">
            <FolderPlus size={16} aria-hidden="true" />
            Add music
          </Link>
        </EmptyState>
      ) : !trimmed ? (
        <div className="panel px-5 py-6">
          <h2 className="section-title">Start typing</h2>
          <p className="mt-1.5 text-[14px] leading-relaxed text-glow">
            Search looks at track titles, artists, albums, and playlist names and descriptions. Press <kbd>/</kbd> from anywhere in the app to jump
            back here.
          </p>
          {suggestions.length > 0 ? (
            <>
              <div className="eyebrow mt-6 mb-2 text-glow">Try something from your library</div>
              <div className="flex flex-wrap gap-2">
                {suggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    className="chip border-line bg-ground text-ink hover:border-glow hover:bg-raised"
                    onClick={() => {
                      setQuery(suggestion);
                      inputRef.current?.focus();
                    }}
                  >
                    <Search size={13} aria-hidden="true" className="text-glow" />
                    {suggestion}
                  </button>
                ))}
              </div>
            </>
          ) : null}
        </div>
      ) : results && results.total === 0 ? (
        <EmptyState
          icon={SearchX}
          title={`Nothing matched “${trimmed}”`}
          description="Check the spelling, or try an artist, album, or track title. Search also ignores accents and punctuation."
          testId="search-no-results"
        >
          <button type="button" className="btn btn-secondary" onClick={() => { setQuery(''); inputRef.current?.focus(); }}>
            <X size={16} aria-hidden="true" />
            Clear search
          </button>
        </EmptyState>
      ) : results ? (
        <div className="flex flex-col gap-9" aria-live="polite" data-testid="search-results">
          <p className="font-mono text-[12px] text-soft" data-testid="search-count">
            {pluralize(results.total, 'result')} for “{trimmed}”
          </p>

          {results.tracks.length > 0 ? (
            <section aria-labelledby="search-tracks-heading">
              <SectionHeading title="Tracks" count={String(results.tracks.length)} id="search-tracks-heading" />
              <TrackList
                tracks={results.tracks}
                contextIds={trackIds}
                contextLabel={`Search: ${trimmed}`}
                testId="search-tracklist"
                ariaLabel={`Track results for ${trimmed}`}
              />
            </section>
          ) : null}

          {results.albums.length > 0 ? (
            <section aria-labelledby="search-albums-heading">
              <SectionHeading title="Albums" count={String(results.albums.length)} id="search-albums-heading" />
              <div className="album-grid">
                {results.albums.map((album) => (
                  <AlbumCard key={album.id} album={album} />
                ))}
              </div>
            </section>
          ) : null}

          {results.playlists.length > 0 ? (
            <section aria-labelledby="search-playlists-heading">
              <SectionHeading title="Playlists" count={String(results.playlists.length)} id="search-playlists-heading" />
              <ul className="grid gap-3 sm:grid-cols-2">
                {results.playlists.map((playlist) => {
                  const trackCount = playlist.trackIds.filter((id) => trackMap.has(id)).length;
                  const cover = playlist.trackIds.map((id) => trackMap.get(id)?.coverUrl).find(Boolean) || null;
                  return (
                    <li key={playlist.id}>
                      <Link
                        to={`/playlists/${playlist.id}`}
                        className="panel group flex items-center gap-3 px-4 py-3 transition-[border-color,transform] duration-150 ease-[cubic-bezier(.2,.8,.2,1)] hover:-translate-y-0.5 hover:border-glow"
                      >
                        <Artwork src={cover} alt={`${playlist.name} cover`} className="h-11 w-11" rounded="control" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[14px] font-semibold text-ink transition-colors group-hover:text-glow">{playlist.name}</div>
                          <div className="truncate text-[12px] text-glow">{pluralize(trackCount, 'track')}</div>
                        </div>
                        <ListMusic size={16} className="shrink-0 text-glow" aria-hidden="true" />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}
    </PageTransition>
  );
}
