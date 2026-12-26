import { useQuery } from '@tanstack/react-query';
import { Activity, LoaderCircle } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { QUALITY_LABEL_TEXT, SOURCE_CEILING_TEXT, normaliseQualityLabel, qualityLabelText } from '../lib/quality';
import { useLibrary } from '../lib/queries';
import { useUiStore } from '../lib/uiStore';
import { AppDialog } from './Dialog';

function formatAnalyzed(value: string | null): string {
  if (!value) return 'Not analyzed yet';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)} UTC`;
}

function confidenceText(confidence: string | null): string {
  switch (confidence) {
    case 'consistent':
      return 'Consistent spectrum';
    case 'likely_transcode':
      return 'Evidence of a likely lossy ancestor';
    case 'inconclusive':
      return 'Inconclusive';
    default:
      return 'Not measured';
  }
}

function formatCutoff(hz: number | null): string {
  if (hz == null) return 'Not measured';
  return `${(Number(hz) / 1000).toFixed(2)} kHz`;
}

function formatShelf(value: number | null): string {
  if (value == null) return 'Not measured';
  return `${Number(value).toFixed(1)} dB per kHz`;
}

export function QualityEvidenceDialog() {
  const trackId = useUiStore((state) => state.qualityEvidenceTrackId);
  const close = useUiStore((state) => state.closeQualityEvidence);
  const { data: library } = useLibrary();
  const open = trackId != null;
  const track = library?.tracks.find((item) => item.id === trackId);

  const extraQuery = useQuery({
    queryKey: ['track-metadata-extra', trackId],
    queryFn: () => api.trackMetadataExtra(trackId as number),
    enabled: open && trackId != null,
    staleTime: 0,
  });

  const quality = extraQuery.data?.quality || null;
  const label = normaliseQualityLabel(quality?.qualityLabel);
  const labelText = qualityLabelText(label);
  const analyzed = Boolean(quality?.analyzedAt);
  const title = track ? `${track.title}` : 'Quality evidence';

  return (
    <AppDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title="Quality evidence"
      description={
        track
          ? `${track.title} by ${track.artist}. Stored evidence for this file. Labels describe evidence, not a verdict.`
          : 'Stored evidence for this file. Labels describe evidence, not a verdict.'
      }
      wide
      testId="quality-evidence-dialog"
      footer={
        <button type="button" className="btn btn-secondary" onClick={close} data-testid="quality-evidence-close">
          Close
        </button>
      }
    >
      {extraQuery.isPending && open ? (
        <div className="flex items-center gap-3 text-[14px] text-glow" role="status" aria-live="polite" data-testid="quality-evidence-loading">
          <LoaderCircle size={16} className="spin" aria-hidden="true" />
          Loading stored quality evidence for {title}...
        </div>
      ) : extraQuery.isError ? (
        <div className="rounded-[10px] border border-line bg-ground p-4" role="alert" data-testid="quality-evidence-error">
          <p className="text-[14px] text-ink">
            {extraQuery.error instanceof ApiError ? extraQuery.error.message : 'Quality evidence could not be loaded for this track.'}
          </p>
          <p className="mt-1 text-[12px] text-glow">
            {extraQuery.error instanceof ApiError ? extraQuery.error.recovery : 'Check that the app is still running, then try again.'}
          </p>
          <button type="button" className="btn btn-secondary btn-sm mt-3" onClick={() => void extraQuery.refetch()}>
            Try again
          </button>
        </div>
      ) : !quality || !analyzed || label === 'unknown' ? (
        <div className="flex flex-col gap-3" data-testid="quality-evidence-empty">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="inline-flex items-center rounded-full border border-line bg-raised px-2.5 py-0.5 text-[12px] font-semibold text-ink"
              data-testid="evidence-label"
              data-label={label}
            >
              {labelText}
            </span>
            <span className="text-[12px] text-glow" data-testid="evidence-ceiling">
              Source ceiling: {SOURCE_CEILING_TEXT[quality?.sourceCeiling || 'unknown'] || 'Unknown'}
            </span>
          </div>
          <p className="text-[14px] leading-relaxed text-ink" data-testid="evidence-sentence">
            {quality?.qualityNotes ||
              'Quality analysis is pending for this track. No label, cutoff, shelf or spectrogram is shown until local analysis runs with ffprobe and ffmpeg.'}
          </p>
          <p className="text-[12px] leading-relaxed text-glow" data-testid="evidence-analyzed">
            Analyzed: {formatAnalyzed(quality?.analyzedAt || null)}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-4" data-testid="quality-evidence-content">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="inline-flex items-center rounded-full border border-line bg-raised px-2.5 py-0.5 text-[12px] font-semibold text-ink"
              data-testid="evidence-label"
              data-label={label}
            >
              {QUALITY_LABEL_TEXT[label]}
            </span>
            <span className="text-[12px] text-glow" data-testid="evidence-ceiling">
              Source ceiling: {SOURCE_CEILING_TEXT[quality.sourceCeiling] || 'Unknown'}
            </span>
            {quality.spectralConfidence === 'likely_transcode' ? (
              <span className="inline-flex items-center gap-1 text-[12px] text-glow">
                <Activity size={12} aria-hidden="true" />
                Evidence view
              </span>
            ) : null}
          </div>

          <div className="overflow-hidden rounded-[10px] border border-line bg-ground">
            {quality.spectrogramFile ? (
              <img
                src={`/api/tracks/${trackId}/spectrogram?t=${encodeURIComponent(quality.analyzedAt || '')}`}
                alt={`Stored spectrogram for ${title}`}
                className="block h-auto w-full"
                data-testid="evidence-spectrogram"
              />
            ) : (
              <p className="p-4 text-[13px] leading-relaxed text-glow" data-testid="evidence-spectrogram-empty">
                No spectrogram thumbnail is stored for this track. Run analysis again when ffmpeg is available to make one.
              </p>
            )}
          </div>

          {label === 'lossless_container_unverified' || quality.spectralConfidence === 'inconclusive' ? (
            <div className="rounded-[10px] border border-line bg-raised px-3 py-2.5 text-[13px] leading-relaxed text-ink" data-testid="evidence-inconclusive">
              Evidence is not enough to call this lossless or a transcode. Dark, lo-fi, vinyl and quiet audio can look like a transcode. Galaxy will not guess.
            </div>
          ) : null}

          <dl className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4" data-testid="evidence-values">
            <div className="rounded-[10px] border border-line bg-ground p-2.5 sm:p-3">
              <dt className="label !mb-0">Cutoff</dt>
              <dd className="mt-1 font-mono text-[13px] text-ink" data-testid="evidence-cutoff">
                {formatCutoff(quality.spectralCutoffHz)}
              </dd>
            </div>
            <div className="rounded-[10px] border border-line bg-ground p-2.5 sm:p-3">
              <dt className="label !mb-0">Shelf</dt>
              <dd className="mt-1 font-mono text-[13px] text-ink" data-testid="evidence-shelf">
                {formatShelf(quality.spectralShelfDbPerKhz)}
              </dd>
            </div>
            <div className="rounded-[10px] border border-line bg-ground p-2.5 sm:p-3">
              <dt className="label !mb-0">Confidence</dt>
              <dd className="mt-1 font-mono text-[13px] text-ink" data-testid="evidence-confidence">
                {confidenceText(quality.spectralConfidence)}
              </dd>
            </div>
            <div className="rounded-[10px] border border-line bg-ground p-2.5 sm:p-3">
              <dt className="label !mb-0">Analyzed</dt>
              <dd className="mt-1 font-mono text-[13px] text-ink" data-testid="evidence-analyzed">
                {formatAnalyzed(quality.analyzedAt)}
              </dd>
            </div>
            <div className="rounded-[10px] border border-line bg-ground p-2.5 sm:p-3 lg:col-span-4">
              <dt className="label !mb-0">Transformations</dt>
              <dd className="mt-1 font-mono text-[13px] text-ink" data-testid="evidence-transformations">
                {quality.transformations.length > 0 ? quality.transformations.map((item) => item.replace(/_/g, ' ')).join(', ') : 'None recorded'}
              </dd>
            </div>
          </dl>

          <div className="rounded-[10px] border border-line bg-ground p-3" data-testid="evidence-verify">
            <div className="label !mb-1">What would verify a lossless origin</div>
            <p className="text-[13px] leading-relaxed text-ink">
              A credible lossless acquisition source (CD rip or a lossless store) plus a spectrum that stays consistent with lossless up to the passband limit and has no steep shelf. A different encoder or a damaged file can still hide the origin, so this stays evidence, not proof.
            </p>
          </div>

          <div className="rounded-[10px] border border-line bg-ground p-3">
            <div className="label !mb-1">Evidence sentence</div>
            <p className="text-[14px] leading-relaxed text-ink" data-testid="evidence-sentence">
              {quality.qualityNotes || 'Analysis is recorded for this track. The file was not changed.'}
            </p>
            <p className="mt-2 text-[12px] leading-relaxed text-glow">
              The source ceiling is permanent. This view reports evidence only and never changes, deletes or replaces the audio file.
            </p>
          </div>

          {quality.codec || quality.container ? (
            <p className="font-mono text-[11px] leading-relaxed text-glow" data-testid="evidence-facts">
              {[
                quality.codec ? `Codec ${quality.codec.toUpperCase()}` : null,
                quality.container ? `container ${quality.container.toUpperCase()}` : null,
                quality.bitDepth ? `${quality.bitDepth}-bit` : null,
                quality.sampleRate ? `${(quality.sampleRate / 1000).toFixed(quality.sampleRate % 1000 === 0 ? 0 : 1)} kHz` : null,
                quality.bitrate ? `${Math.round(quality.bitrate / 1000)} kbps` : null,
              ]
                .filter(Boolean)
                .join(' / ')}
            </p>
          ) : null}
        </div>
      )}
    </AppDialog>
  );
}
