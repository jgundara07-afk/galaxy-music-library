import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as RadixCheckbox from '@radix-ui/react-checkbox';
import { AlertTriangle, Check, CheckCircle2, LoaderCircle, RotateCcw, Search, Wand2 } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { LIBRARY_KEY, STATS_KEY, useLibrary } from '../lib/queries';
import { useUiStore } from '../lib/uiStore';
import type { BatchApplyResult, BatchPreview, BatchDiff, TrackEditFields } from '../lib/types';
import { normalizeSearchText } from '../lib/search';
import { AppDialog } from './Dialog';

const FIELD_LABELS: Record<keyof TrackEditFields, string> = {
  title: 'Title',
  artist: 'Artist',
  albumArtist: 'Album artist',
  album: 'Album',
  year: 'Year',
  genre: 'Genre',
  trackNumber: 'Track no.',
  discNumber: 'Disc no.',
};

interface FieldInputs {
  title: string;
  artist: string;
  albumArtist: string;
  album: string;
  year: string;
  genre: string;
  trackNumber: string;
  discNumber: string;
}

const EMPTY_INPUTS: FieldInputs = { title: '', artist: '', albumArtist: '', album: '', year: '', genre: '', trackNumber: '', discNumber: '' };
const NUMERIC_FIELDS: Array<keyof TrackEditFields> = ['year', 'trackNumber', 'discNumber'];

function buildChanges(inputs: FieldInputs): { changes: TrackEditFields; error: string | null } {
  const changes: Record<string, string | number> = {};
  for (const key of Object.keys(FIELD_LABELS) as Array<keyof TrackEditFields>) {
    const raw = inputs[key].trim();
    if (!raw) continue;
    if (NUMERIC_FIELDS.includes(key)) {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) return { changes: changes as TrackEditFields, error: `${FIELD_LABELS[key]} must be a whole number.` };
      changes[key] = n;
      continue;
    }
    changes[key] = raw;
  }
  if (Object.keys(changes).length === 0) return { changes: changes as TrackEditFields, error: 'Type a value in at least one field first. Blank fields are not changed.' };
  return { changes: changes as TrackEditFields, error: null };
}

function describeError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return [error.message, error.recovery].filter(Boolean).join(' ');
  return fallback;
}

function formatValue(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return 'blank';
  return String(value);
}

function DiffList({ diffs }: { diffs: BatchDiff[] }) {
  return (
    <ul className="flex flex-col gap-1">
      {diffs.map((diff) => (
        <li key={diff.field} className="text-[12px] text-ink">
          <span className="font-mono text-glow">{FIELD_LABELS[diff.field as keyof TrackEditFields] || diff.field}:</span>{' '}
          <span className="text-soft line-through">{formatValue(diff.from)}</span> <span aria-hidden="true" className="text-glow">→</span>{' '}
          <span className="font-semibold">{formatValue(diff.to)}</span>
        </li>
      ))}
    </ul>
  );
}

export function BatchEditorDialog({
  open,
  onOpenChange,
  initialTrackIds = [],
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTrackIds?: number[];
}) {
  const { data: library } = useLibrary();
  const queryClient = useQueryClient();
  const showToast = useUiStore((state) => state.showToast);
  const tracks = library?.tracks ?? [];

  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [inputs, setInputs] = useState<FieldInputs>(EMPTY_INPUTS);
  const [preview, setPreview] = useState<BatchPreview | null>(null);
  const [result, setResult] = useState<BatchApplyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!open) return;
    setFilter('');
    setSelected(new Set(initialTrackIds));
    setInputs(EMPTY_INPUTS);
    setPreview(null);
    setResult(null);
    setError(null);
    setConfirming(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const shown = useMemo(() => {
    const tokens = normalizeSearchText(filter).split(' ').filter(Boolean);
    if (tokens.length === 0) return tracks;
    return tracks.filter((track) => {
      const hay = normalizeSearchText(`${track.title} ${track.artist} ${track.album || ''} ${track.albumArtist || ''}`);
      return tokens.every((token) => hay.includes(token));
    });
  }, [tracks, filter]);

  const toggle = (id: number) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setPreview(null);
    setConfirming(false);
    setResult(null);
    setError(null);
  };

  const selectAllShown = () => {
    setSelected((current) => {
      const next = new Set(current);
      for (const track of shown) next.add(track.id);
      return next;
    });
    setPreview(null);
  };

  const previewMutation = useMutation({
    mutationFn: async () => {
      const built = buildChanges(inputs);
      if (built.error) throw new Error(built.error);
      return api.batchPreview([...selected], built.changes);
    },
    onSuccess: (data) => {
      setPreview(data);
      setConfirming(false);
      setResult(null);
      setError(null);
    },
    onError: (err: unknown) => {
      setPreview(null);
      setError(describeError(err, 'The preview could not be built. Try again.'));
    },
  });

  const applyMutation = useMutation({
    mutationFn: async () => {
      if (!preview) throw new Error('Preview the changes first.');
      return api.batchApply([...selected], preview.changes);
    },
    onSuccess: (data) => {
      setResult(data);
      setPreview(null);
      setConfirming(false);
      void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
      void queryClient.invalidateQueries({ queryKey: STATS_KEY });
      showToast(
        data.failed.length === 0
          ? `Updated ${data.applied} ${data.applied === 1 ? 'track' : 'tracks'}. Backups were saved first.`
          : `Updated ${data.applied}; ${data.failed.length} could not be updated.`,
        data.failed.length === 0 ? 'success' : 'error',
      );
    },
    onError: (err: unknown) => {
      setConfirming(false);
      setError(describeError(err, 'The batch could not be applied. Nothing was changed for tracks that failed.'));
    },
  });

  const rollbackMutation = useMutation({
    mutationFn: async () => {
      if (!result) throw new Error('Nothing to roll back.');
      return api.rollbackBatch(result.batchId);
    },
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
      void queryClient.invalidateQueries({ queryKey: STATS_KEY });
      showToast(`Rolled back ${data.rolledBack} ${data.rolledBack === 1 ? 'track' : 'tracks'} to the backup snapshot.`, data.failed.length === 0 ? 'success' : 'error');
      setResult((current) => (current ? { ...current, applied: Math.max(0, current.applied - data.rolledBack) } : current));
    },
    onError: (err: unknown) => setError(describeError(err, 'The rollback failed. Check the Backups folder.')),
  });

  const busy = previewMutation.isPending || applyMutation.isPending || rollbackMutation.isPending;
  const selectedCount = selected.size;

  return (
    <AppDialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      title="Batch edit tags"
      description="Change the same field on several tracks at once. Preview shows every change first, and a backup snapshot is saved before any file is rewritten."
      wide
      testId="batch-dialog"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Close
          </button>
          {result && result.applied > 0 && !rollbackMutation.isSuccess ? (
            <button type="button" className="btn btn-secondary" onClick={() => rollbackMutation.mutate()} disabled={busy} data-testid="batch-rollback">
              {rollbackMutation.isPending ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <RotateCcw size={16} aria-hidden="true" />}
              Roll back this batch
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => previewMutation.mutate()}
            disabled={busy || selectedCount === 0}
            data-testid="batch-preview"
          >
            {previewMutation.isPending ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Wand2 size={16} aria-hidden="true" />}
            Preview changes
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {/* Step 1: tracks */}
        <section aria-labelledby="batch-tracks-heading">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="batch-tracks-heading" className="text-[14px] font-semibold text-ink">
              1. Choose tracks <span className="font-normal text-glow">({selectedCount} selected)</span>
            </h3>
            <button type="button" className="btn btn-ghost btn-sm" onClick={selectAllShown} disabled={shown.length === 0}>
              Select all shown
            </button>
          </div>
          <div className="relative mt-2">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-soft" aria-hidden="true" />
            <input
              type="search"
              className="field h-9 pl-9 text-[14px]"
              placeholder="Filter tracks by title, artist, or album"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              aria-label="Filter tracks for batch edit"
              data-testid="batch-filter"
            />
          </div>
          <div className="mt-2 max-h-44 overflow-y-auto rounded-[8px] border border-line bg-ground" data-testid="batch-track-list">
            {shown.length === 0 ? (
              <p className="px-3 py-3 text-[12px] text-glow">No tracks match that filter.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {shown.map((track) => (
                  <li key={track.id}>
                    <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-surface">
                      <RadixCheckbox.Root
                        className="checkbox-root"
                        checked={selected.has(track.id)}
                        onCheckedChange={() => toggle(track.id)}
                        aria-label={`Select ${track.title}`}
                        data-testid={`batch-select-${track.id}`}
                      >
                        <RadixCheckbox.Indicator>
                          <Check size={13} aria-hidden="true" />
                        </RadixCheckbox.Indicator>
                      </RadixCheckbox.Root>
                      <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{track.title}</span>
                      <span className="min-w-0 max-w-[45%] truncate text-[12px] text-glow">{track.artist}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* Step 2: fields */}
        <section aria-labelledby="batch-fields-heading">
          <h3 id="batch-fields-heading" className="text-[14px] font-semibold text-ink">
            2. Fill in the fields to change
          </h3>
          <p className="mt-1 text-[12px] leading-relaxed text-glow">Blank fields are left as they are on each track.</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {(Object.keys(FIELD_LABELS) as Array<keyof TrackEditFields>).map((key) => (
              <div key={key}>
                <label className="label" htmlFor={`batch-${key}`}>
                  {FIELD_LABELS[key]}
                </label>
                <input
                  id={`batch-${key}`}
                  className="field h-9 text-[14px]"
                  value={inputs[key]}
                  onChange={(event) => {
                    setInputs((current) => ({ ...current, [key]: event.target.value }));
                    setPreview(null);
                    setConfirming(false);
                    setError(null);
                  }}
                  inputMode={NUMERIC_FIELDS.includes(key) ? 'numeric' : undefined}
                  autoComplete="off"
                  data-testid={`batch-field-${key}`}
                />
              </div>
            ))}
          </div>
        </section>

        {error ? (
          <div className="flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2.5 text-[14px] text-rose" role="alert" data-testid="batch-error">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}

        {/* Preview */}
        {preview ? (
          <section className="panel-raised px-4 py-4" aria-labelledby="batch-preview-heading" data-testid="batch-preview-result">
            <h3 id="batch-preview-heading" className="text-[14px] font-semibold text-ink">
              {preview.affected === 0 ? 'No track would change' : `${preview.affected} ${preview.affected === 1 ? 'track' : 'tracks'} will change`}
            </h3>
            <p className="mt-1 text-[12px] text-glow">
              {preview.requested} selected
              {preview.unchanged > 0 ? ` / ${preview.unchanged} already match` : ''}
              {preview.missing.length > 0 ? ` / ${preview.missing.length} no longer in the library` : ''}
            </p>
            {preview.tracks.length > 0 ? (
              <ul className="mt-3 flex max-h-44 flex-col gap-2 overflow-y-auto">
                {preview.tracks.map((entry) => (
                  <li key={entry.trackId} className="rounded-[8px] border border-line bg-ground px-3 py-2" data-testid={`batch-preview-${entry.trackId}`}>
                    <div className="text-[14px] font-medium text-ink">{entry.title}</div>
                    <div className="text-[12px] text-glow">{entry.artist}</div>
                    <div className="mt-1.5">
                      <DiffList diffs={entry.diff} />
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
            {preview.affected > 0 ? (
              <div className="mt-4 flex flex-wrap items-center gap-3">
                {confirming ? (
                  <>
                    <span className="text-[14px] text-ink">
                      Apply to {preview.affected} {preview.affected === 1 ? 'track' : 'tracks'}? Backups are saved first.
                    </span>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => applyMutation.mutate()} disabled={busy} data-testid="batch-confirm-apply">
                      {applyMutation.isPending ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
                      {applyMutation.isPending ? 'Applying…' : 'Yes, apply changes'}
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirming(false)} disabled={busy}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setConfirming(true)} disabled={busy} data-testid="batch-apply">
                    Apply {preview.affected} {preview.affected === 1 ? 'change' : 'changes'}
                  </button>
                )}
              </div>
            ) : null}
          </section>
        ) : null}

        {/* Result */}
        {result ? (
          <section className="panel-raised px-4 py-4" role="status" data-testid="batch-result">
            <div className="flex items-start gap-3">
              <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-glow" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <h3 className="text-[14px] font-semibold text-ink">
                  {result.applied} {result.applied === 1 ? 'track' : 'tracks'} updated
                  {result.failed.length > 0 ? `, ${result.failed.length} failed` : ''}
                </h3>
                <p className="mt-1 text-[12px] text-glow">
                  Batch {result.batchId}. Backups are in Data folder / Backups / tags.
                  {result.unaffected > 0 ? ` ${result.unaffected} already matched and were not rewritten.` : ''}
                </p>
                {result.failed.length > 0 ? (
                  <ul className="mt-2 flex flex-col gap-1 text-[12px] text-rose">
                    {result.failed.map((item) => (
                      <li key={item.trackId}>
                        {item.title}: {item.error.message}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </div>
          </section>
        ) : null}
      </div>
    </AppDialog>
  );
}
