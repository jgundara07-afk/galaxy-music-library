import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ExternalLink, ShieldAlert, ShieldCheck, ShieldQuestion, WifiOff } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { SearchAddResult, SearchAddResponse, SearchRightsState } from '../lib/types';
import { useUiStore } from '../lib/uiStore';

const RIGHTS_ICON: Record<SearchRightsState, typeof ShieldCheck> = {
  confirmed_free: ShieldCheck,
  unknown: ShieldQuestion,
  blocked: ShieldAlert,
};

const RIGHTS_CLASS: Record<SearchRightsState, string> = {
  confirmed_free: 'rights-badge-confirmed',
  unknown: 'rights-badge-unknown',
  blocked: 'rights-badge-blocked',
};

export function SearchAddPanel() {
  const queryClient = useQueryClient();
  const showToast = useUiStore((state) => state.showToast);
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [submitted, setSubmitted] = useState<{ title: string; artist: string; stamp: number } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [addedKeys, setAddedKeys] = useState<Record<string, boolean>>({});

  const search = useQuery<SearchAddResponse>({
    queryKey: ['search-add', submitted?.title, submitted?.artist, submitted?.stamp],
    queryFn: () => api.searchAdd(submitted!.title, submitted!.artist),
    enabled: Boolean(submitted),
    staleTime: 30_000,
    retry: false,
  });

  const wishlist = useQuery({
    queryKey: ['search-wishlist'],
    queryFn: api.searchWishlist,
    staleTime: 5_000,
  });

  const addMutation = useMutation({
    mutationFn: (result: SearchAddResult) =>
      api.addToSearchWishlist({
        title: result.title,
        artist: result.artist,
        album: result.album,
        year: result.year,
        source: result.source,
        sourceUrl: result.sourceUrl,
        rightsState: result.rightsState,
        rightsEvidence: result.rightsEvidence,
      }),
    onSuccess: (data, result) => {
      setAddedKeys((current) => ({ ...current, [result.key]: true }));
      showToast(
        data.alreadyAdded ? `${result.title} is already in the wishlist.` : `${result.title} saved to the wishlist. No file was downloaded.`,
        'success',
      );
      void queryClient.invalidateQueries({ queryKey: ['search-wishlist'] });
    },
    onError: (error) => {
      showToast(error instanceof ApiError ? error.message : 'That result could not be added to the wishlist. Try again.', 'error');
    },
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const cleanTitle = title.trim();
    const cleanArtist = artist.trim();
    if (!cleanTitle) {
      setFormError('Enter a track title to search official sources.');
      return;
    }
    setFormError(null);
    setAddedKeys({});
    setSubmitted({ title: cleanTitle, artist: cleanArtist, stamp: Date.now() });
  };

  const data = search.data;
  const results = data?.results ?? [];
  const entries = wishlist.data?.entries ?? [];

  return (
    <section className="panel mt-8 p-4 sm:p-5" aria-labelledby="search-add-heading" data-testid="search-add-panel">
      <div className="flex flex-col gap-1">
        <div className="eyebrow">Rights-safe search &amp; add</div>
        <h2 id="search-add-heading" className="section-title">
          Find a track on official sources
        </h2>
        <p className="text-[13px] leading-relaxed text-soft">
          Search MusicBrainz by title and artist. Every result shows its rights state before any add. Add saves a wishlist entry with the source
          link and rights state. It never downloads a file and never claims a download.
        </p>
      </div>

      <form className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end" onSubmit={onSubmit} data-testid="search-add-form">
        <div className="min-w-0">
          <label htmlFor="search-add-title" className="label">
            Track title
          </label>
          <input
            id="search-add-title"
            type="search"
            className="field"
            placeholder="For example: Open Skies"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            data-testid="search-add-title"
          />
        </div>
        <div className="min-w-0">
          <label htmlFor="search-add-artist" className="label">
            Artist
          </label>
          <input
            id="search-add-artist"
            type="search"
            className="field"
            placeholder="For example: Public Domain Players"
            value={artist}
            onChange={(event) => setArtist(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            data-testid="search-add-artist"
          />
        </div>
        <button type="submit" className="btn btn-primary sm:mb-[1px]" disabled={search.isFetching} data-testid="search-add-submit">
          {search.isFetching ? 'Searching…' : 'Search official sources'}
        </button>
      </form>

      {formError ? (
        <p className="mt-3 text-[13px] text-rose" role="alert" data-testid="search-add-form-error">
          {formError}
        </p>
      ) : null}

      {!submitted ? (
        <p className="mt-4 text-[13px] text-soft" data-testid="search-add-idle">
          Enter a track title and artist to see results and their rights before adding anything.
        </p>
      ) : search.isError ? (
        <div className="mt-4 rounded-[8px] border border-line bg-ground px-4 py-3 text-[13px] text-rose" role="alert" data-testid="search-add-error">
          {search.error instanceof ApiError ? search.error.message : 'Official sources could not be searched. Try again.'}
        </div>
      ) : search.isPending ? (
        <p className="mt-4 text-[13px] text-soft" data-testid="search-add-loading">
          Searching official sources…
        </p>
      ) : data ? (
        <div className="mt-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-soft">
            <span>
              Source: {data.source} / {data.query.title}
              {data.query.artist ? ` by ${data.query.artist}` : ''}
            </span>
            {data.cached ? (
              <span className="badge badge-glow" data-testid="search-add-cached">
                From cache
              </span>
            ) : null}
            {data.fixture ? (
              <span className="badge badge-glow" data-testid="search-add-fixture">
                Fixture official-source data (not live)
              </span>
            ) : null}
          </div>

          {data.state === 'no_network' ? (
            <div className="flex items-start gap-3 rounded-[8px] border border-line bg-ground px-4 py-3" role="status" data-testid="search-add-no-network">
              <WifiOff size={18} className="mt-0.5 shrink-0 text-rose" aria-hidden="true" />
              <div className="text-[13px] leading-relaxed text-glow">
                <div className="font-semibold text-ink">No network connection</div>
                <div>{data.message || 'Official sources could not be reached. Check your connection. Nothing was added or changed.'}</div>
              </div>
            </div>
          ) : data.state === 'empty' ? (
            <div className="rounded-[8px] border border-line bg-ground px-4 py-3 text-[13px] text-glow" role="status" data-testid="search-add-empty">
              No results from official sources for “{data.query.title}”{data.query.artist ? ` by ${data.query.artist}` : ''}. Check the spelling or try a
              shorter title. Nothing was added or changed.
            </div>
          ) : (
            <ul className="flex flex-col gap-2" aria-label="Official source search results">
              {results.map((result, index) => {
                const Icon = RIGHTS_ICON[result.rightsState];
                const added = Boolean(addedKeys[result.key]);
                const disabled = !result.canAdd || addMutation.isPending || added;
                const label = result.blockedForAdd
                  ? 'Cannot add (blocked)'
                  : result.duplicate
                    ? 'Already in library'
                    : added
                      ? 'In wishlist'
                      : 'Add to wishlist';
                return (
                  <li
                    key={result.key}
                    className="rounded-[8px] border border-line bg-ground px-3 py-3"
                    data-testid={`search-add-result-${index}`}
                    data-rights={result.rightsState}
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14px] font-semibold text-ink">{result.title}</span>
                          <span className="text-[13px] text-soft">{result.artist}</span>
                        </div>
                        <div className="mt-0.5 text-[12px] text-soft">
                          {[result.album, result.year, result.source].filter(Boolean).join(' / ')}
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <span className={`rights-badge ${RIGHTS_CLASS[result.rightsState]}`} data-testid={`rights-badge-${result.rightsState}-${index}`}>
                            <Icon size={13} aria-hidden="true" />
                            {result.rightsLabel}
                          </span>
                          <a
                            href={result.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[12px] text-glow underline-offset-4 hover:underline"
                            data-testid={`search-add-source-${index}`}
                          >
                            Source page
                            <ExternalLink size={12} aria-hidden="true" />
                          </a>
                        </div>
                        <p className="mt-1.5 text-[12px] leading-relaxed text-soft">{result.rightsNote}</p>
                        {result.rightsState === 'unknown' ? (
                          <p className="mt-1.5 text-[12px] font-medium text-glow" data-testid={`search-add-unknown-no-download-${index}`}>
                            Unknown rights: wishlist only. No download happens.
                          </p>
                        ) : null}
                        {result.duplicate ? (
                          <p className="mt-1.5 text-[12px] font-medium text-glow" data-testid={`search-add-duplicate-${index}`}>
                            Duplicate result: {result.duplicateLabel}.
                          </p>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        className={result.canAdd && !added ? 'btn btn-secondary btn-sm shrink-0' : 'btn btn-ghost btn-sm shrink-0'}
                        disabled={disabled}
                        onClick={() => addMutation.mutate(result)}
                        data-testid={`search-add-btn-${index}`}
                        title={result.blockedForAdd ? 'Blocked results cannot be added' : undefined}
                      >
                        {added ? <CheckCircle2 size={14} aria-hidden="true" /> : null}
                        {label}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}

      <div className="mt-5 border-t border-line pt-4" data-testid="search-add-wishlist">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-mono text-[12px] uppercase tracking-[0.08em] text-glow">Wishlist entries from search</h3>
          <span className="font-mono text-[12px] text-soft" data-testid="search-wishlist-count">
            {entries.length} {entries.length === 1 ? 'entry' : 'entries'} / wishlist only, never a download
          </span>
        </div>
        {entries.length === 0 ? (
          <p className="mt-2 text-[13px] text-soft" data-testid="search-wishlist-empty">
            No search wishlist entries yet. Add a result above to keep its source link and rights state.
          </p>
        ) : (
          <ul className="mt-2 flex flex-col gap-2">
            {entries.map((entry, index) => {
              const Icon = RIGHTS_ICON[entry.rightsState];
              return (
                <li
                  key={entry.id}
                  className="flex flex-col gap-1 rounded-[8px] border border-line bg-ground px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
                  data-testid={`search-wishlist-entry-${index}`}
                >
                  <div className="min-w-0">
                    <div className="truncate text-[13px] text-ink">
                      <span className="font-semibold">{entry.title}</span> <span className="text-soft">/ {entry.artist}</span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px] text-soft">
                      <span className={`rights-badge ${RIGHTS_CLASS[entry.rightsState]}`}>
                        <Icon size={12} aria-hidden="true" />
                        {entry.rightsLabel}
                      </span>
                      <a href={entry.sourceUrl} target="_blank" rel="noreferrer" className="text-glow underline-offset-4 hover:underline">
                        {entry.source} source link
                      </a>
                      <span>Wishlist entry only. Not downloaded.</span>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
