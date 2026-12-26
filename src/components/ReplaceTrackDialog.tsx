import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Archive, CheckCircle2, LoaderCircle, RotateCcw, ShieldCheck } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useLibrary } from '../lib/queries';
import { useUiStore } from '../lib/uiStore';
import { ACQUISITION_ORIGINS, REPLACE_STEPS, acquisitionLabel, replacementActionLabel } from '../lib/upgrade';
import type { ReplaceAssetResult, UndoReplaceResult, UpgradeCandidate, UpgradeCheckResult } from '../lib/types';
import { AppDialog } from './Dialog';
import { formatClock } from '../lib/format';

const LOSSLESS_FORMATS = new Set(['flac', 'wav', 'aiff', 'aif', 'ape', 'wv', 'alac']);

function apiMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return [error.message, error.recovery].filter(Boolean).join(' ');
  return fallback;
}

function formatWhen(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)} UTC`;
}

interface ReplaceTrackDialogProps {
  target: UpgradeCandidate;
  onClose: () => void;
  onChanged: () => void;
}

export function ReplaceTrackDialog({ target, onClose, onChanged }: ReplaceTrackDialogProps) {
  const showToast = useUiStore((state) => state.showToast);
  const { data: library } = useLibrary();
  const [sourceTrackId, setSourceTrackId] = useState<number | ''>('');
  const [origin, setOrigin] = useState('cd_rip');
  const [checkResult, setCheckResult] = useState<UpgradeCheckResult | null>(null);
  const [replaceResult, setReplaceResult] = useState<ReplaceAssetResult | null>(null);
  const [undoResult, setUndoResult] = useState<UndoReplaceResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sources = useMemo(
    () => (library?.tracks ?? []).filter((track) => track.id !== target.trackId && LOSSLESS_FORMATS.has(String(track.format).toLowerCase())),
    [library, target.trackId],
  );

  // Reset dialog state only when the target track changes. A library refetch
  // after a successful replace must not clear the archive and undo result.
  useEffect(() => {
    setCheckResult(null);
    setReplaceResult(null);
    setUndoResult(null);
    setError(null);
    setSourceTrackId('');
  }, [target.trackId]);

  useEffect(() => {
    if (sources.length === 0) return;
    setSourceTrackId((current) => (current !== '' && sources.some((track) => track.id === current) ? current : sources[0].id));
  }, [sources]);

  const selectedSource = sources.find((track) => track.id === sourceTrackId) || null;
  const originOption = ACQUISITION_ORIGINS.find((option) => option.value === origin) || ACQUISITION_ORIGINS[0];

  const runCheck = async () => {
    if (sourceTrackId === '') return;
    setChecking(true);
    setError(null);
    setUndoResult(null);
    try {
      const result = await api.checkReplace(target.trackId, {
        sourceTrackId: Number(sourceTrackId),
        acquisitionOrigin: origin,
        acquisitionSource: originOption.source,
      });
      setCheckResult(result);
    } catch (err) {
      setError(apiMessage(err, 'The match check could not run. Nothing was replaced.'));
    } finally {
      setChecking(false);
    }
  };

  const runReplace = async () => {
    if (sourceTrackId === '' || !checkResult?.ok) return;
    setReplacing(true);
    setError(null);
    try {
      const result = await api.replaceAsset(target.trackId, {
        sourceTrackId: Number(sourceTrackId),
        acquisitionOrigin: origin,
        acquisitionSource: originOption.source,
      });
      setReplaceResult(result);
      onChanged();
      showToast(`Replaced the file for “${target.title}”. Old file archived and undo is available.`, 'success');
    } catch (err) {
      setError(apiMessage(err, 'The replacement did not finish. The original file is still in place and the track still works.'));
    } finally {
      setReplacing(false);
    }
  };

  const runUndo = async () => {
    setUndoing(true);
    setError(null);
    try {
      const result = await api.undoReplace(target.trackId, {});
      setUndoResult(result);
      onChanged();
      showToast(`Undo finished for “${target.title}”. The previous file and label are back. Plays and notes stayed.`, 'success');
    } catch (err) {
      setError(apiMessage(err, 'Undo did not finish. The current replacement file is still in place and the track still works.'));
    } finally {
      setUndoing(false);
    }
  };

  const currentQuality = undoResult?.quality || replaceResult?.quality || null;
  const archivePath = replaceResult?.archivePath || replaceResult?.replacement.archivePath || '';
  const auditRows = undoResult?.audit || replaceResult?.audit || [];

  return (
    <AppDialog
      open
      onOpenChange={(next) => {
        if (!next && !replacing && !undoing) onClose();
      }}
      title="Replace with better file"
      description={`${target.title} by ${target.artist}. Current label: ${target.labelText}. You supply the better file through Add music first. Galaxy never converts or replaces a file on its own.`}
      wide
      testId="replace-track-dialog"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={replacing || undoing} data-testid="replace-close">
            Close
          </button>
          {!replaceResult ? (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void runCheck()}
                disabled={checking || replacing || sourceTrackId === ''}
                data-testid="replace-check"
              >
                {checking ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <ShieldCheck size={16} aria-hidden="true" />}
                {checking ? 'Checking match…' : 'Check match'}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void runReplace()}
                disabled={!checkResult?.ok || replacing || checking || sourceTrackId === ''}
                data-testid="replace-confirm"
              >
                {replacing ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Archive size={16} aria-hidden="true" />}
                {replacing ? 'Replacing safely…' : 'Replace and archive old file'}
              </button>
            </>
          ) : undoResult ? null : (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void runUndo()}
              disabled={undoing || !replaceResult.replacement.canUndo}
              data-testid="replace-undo"
            >
              {undoing ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <RotateCcw size={16} aria-hidden="true" />}
              {undoing ? 'Restoring previous file…' : 'Undo and restore previous file'}
            </button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {error ? (
          <div className="flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2.5 text-[13px] text-rose" role="alert" data-testid="replace-error">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}

        <div className="rounded-[10px] border border-line bg-ground px-4 py-3 text-[13px] leading-relaxed text-ink" data-testid="replace-target-summary">
          <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-glow">Track to upgrade</div>
          <div className="mt-1 break-words font-semibold">
            {target.title} / {target.artist}
          </div>
          <div className="mt-0.5 font-mono text-[12px] text-glow">
            {target.labelText} / {target.format.toUpperCase()} / {formatClock(target.durationMs)} / {target.plays} {target.plays === 1 ? 'play' : 'plays'} /{' '}
            {target.liked ? 'Liked' : 'Not liked'} / {target.playlistCount} {target.playlistCount === 1 ? 'playlist' : 'playlists'}
          </div>
          {replaceResult ? (
            <div className="mt-1 text-[12px] leading-relaxed text-glow">
              Same track identity kept: plays, likes, playlists, notes, provenance, metadata and user edits stay on this track.
            </div>
          ) : null}
        </div>

        {!replaceResult ? (
          <div className="grid gap-3 sm:grid-cols-2" data-testid="replace-source-controls">
            <div className="min-w-0">
              <label className="label" htmlFor="replace-source-select">
                Imported lossless file
              </label>
              {sources.length === 0 ? (
                <div className="rounded-[8px] border border-line bg-ground px-3 py-2.5 text-[13px] leading-relaxed text-glow" data-testid="replace-no-sources">
                  No imported lossless file is available. Import the FLAC or WAV with{' '}
                  <Link to="/add" className="text-ink underline" onClick={onClose}>
                    Add music
                  </Link>{' '}
                  first, then come back here.
                </div>
              ) : (
                <select
                  id="replace-source-select"
                  className="field text-[13px]"
                  value={sourceTrackId}
                  onChange={(event) => {
                    setSourceTrackId(Number(event.target.value));
                    setCheckResult(null);
                    setError(null);
                  }}
                  disabled={replacing}
                  data-testid="replace-source-select"
                >
                  {sources.map((track) => (
                    <option key={track.id} value={track.id}>
                      {track.title} / {track.artist} / {String(track.format).toUpperCase()} / {formatClock(track.durationMs)}
                    </option>
                  ))}
                </select>
              )}
              {selectedSource ? (
                <p className="mt-1.5 break-words text-[12px] leading-relaxed text-glow">
                  Selected: {selectedSource.title} by {selectedSource.artist}, {String(selectedSource.format).toUpperCase()}. This imported copy is consumed
                  after a successful swap. A source with plays, likes, playlist entries or notes is refused.
                </p>
              ) : null}
            </div>
            <div className="min-w-0">
              <label className="label" htmlFor="replace-acquisition-origin">
                Where the better file came from
              </label>
              <select
                id="replace-acquisition-origin"
                className="field text-[13px]"
                value={origin}
                onChange={(event) => {
                  setOrigin(event.target.value);
                  setCheckResult(null);
                  setError(null);
                }}
                disabled={replacing}
                data-testid="replace-acquisition-origin"
              >
                {ACQUISITION_ORIGINS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <p className="mt-1.5 text-[12px] leading-relaxed text-glow">
                Recorded with the audit row as {acquisitionLabel(origin)}. The new label is measured from the file you supplied; Galaxy does not claim
                bit-perfect playback.
              </p>
            </div>
          </div>
        ) : null}

        {checkResult && !replaceResult ? (
          <div
            className={`rounded-[10px] border px-4 py-3 text-[13px] leading-relaxed ${
              checkResult.ok ? 'border-line bg-ground text-ink' : 'border-line bg-raised text-ink'
            }`}
            role="status"
            data-testid="replace-check-result"
            data-result={checkResult.ok ? 'matched' : 'blocked'}
            data-reason={checkResult.reasonCode}
          >
            <div className="flex items-center gap-2 font-semibold">
              {checkResult.ok ? (
                <CheckCircle2 size={16} className="text-glow" aria-hidden="true" />
              ) : (
                <AlertTriangle size={16} className="text-rose" aria-hidden="true" />
              )}
              {checkResult.ok ? 'Match passed. Ready for your confirmation.' : 'Upgrade blocked. Nothing was replaced.'}
            </div>
            <p className="mt-1.5 break-words">{checkResult.reason}</p>
            {checkResult.fingerprint?.ok ? (
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[12px] text-glow">
                <span>Fingerprint similarity {checkResult.fingerprint.similarity}</span>
                <span>Duration difference {checkResult.durationDeltaMs} ms</span>
                <span>
                  Metadata: {String((checkResult.metadata as { titleBaseMatch?: boolean } | null)?.titleBaseMatch) === 'true' ? 'title matches' : 'check title'} /{' '}
                  {String((checkResult.metadata as { artistMatch?: boolean } | null)?.artistMatch) === 'true' ? 'artist matches' : 'check artist'}
                </span>
                {checkResult.sourceQuality ? <span>Supplied file: {checkResult.sourceQuality.labelText}</span> : null}
              </div>
            ) : null}
            {checkResult.reasonCode === 'version_or_remaster_mismatch' ? (
              <p className="mt-2 text-[12px] leading-relaxed text-glow" data-testid="replace-version-routed">
                Routed to the version graph instead of overwriting. {checkResult.versionLinked ? 'The two tracks are linked in the version graph.' : 'The version link could not be saved.'}
              </p>
            ) : null}
          </div>
        ) : null}

        {replaceResult ? (
          <div className="rounded-[10px] border border-line bg-ground px-4 py-3" data-testid="replace-result">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
              <CheckCircle2 size={16} className="text-glow" aria-hidden="true" />
              {undoResult ? 'Undo finished. Previous file and label restored.' : 'Replacement finished. New label: ' + (currentQuality?.qualityLabel === 'verified_lossless' ? 'Verified Lossless' : currentQuality?.qualityLabel || 'updated')}
            </div>
            <div className="mt-2 grid gap-2 text-[12px] leading-relaxed">
              <div>
                <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-glow">Old asset in archive folder</div>
                <div className="mt-0.5 break-all font-mono text-ink" data-testid="replace-archive-path">
                  {archivePath}
                </div>
                <div className="mt-0.5 break-all font-mono text-[11px] text-glow">
                  Old SHA-256 {replaceResult.replacement.oldFileHash.slice(0, 16)}… / Archive copy checked by checksum. No silent delete.
                </div>
              </div>
              {undoResult ? (
                <div className="rounded-[8px] border border-line bg-raised px-3 py-2 text-ink" data-testid="replace-undo-result">
                  Previous file is back at the track. Restored label: {undoResult.quality.qualityLabel === 'verified_lossless' ? 'Verified Lossless' : undoResult.quality.qualityLabel || 'previous label'}. Plays,
                  likes, playlists and notes stayed. The archived old file remains in the archive folder as a record.
                </div>
              ) : (
                <div className="text-glow">
                  Undo restores the archived file and the previous quality label ({target.labelText}). The new file is archived before it leaves the library.
                </div>
              )}
              {auditRows.length > 0 ? (
                <div>
                  <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-glow">Audit: who, what and when</div>
                  <ul className="mt-1 flex flex-col gap-1 font-mono text-[11px] text-ink" data-testid="replace-audit">
                    {auditRows.map((row) => (
                      <li key={row.id} className="break-words">
                        {replacementActionLabel(row.action)} / {row.actor} / {formatWhen(row.createdAt)}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="rounded-[10px] border border-line bg-ground px-4 py-3" data-testid="replace-steps">
          <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-glow">Steps in this flow</div>
          <ol className="mt-2 flex flex-col gap-1.5 text-[12px] leading-relaxed text-glow">
            {REPLACE_STEPS.map((step, index) => (
              <li key={step} className="flex gap-2">
                <span className="shrink-0 font-mono text-ink">{index + 1} /</span>
                <span className="min-w-0 break-words">{step}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </AppDialog>
  );
}
