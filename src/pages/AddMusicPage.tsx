import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import * as RadixCheckbox from '@radix-ui/react-checkbox';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  FileAudio,
  FolderOpen,
  Inbox,
  Link2,
  Link2Off,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  Upload,
  UploadCloud,
  X,
} from 'lucide-react';
import { clsx } from 'clsx';
import { api, ApiError } from '../lib/api';
import { formatBytes, pluralize } from '../lib/format';
import { useInvalidateLibrary } from '../lib/queries';
import { useUiStore } from '../lib/uiStore';
import type { ImportErrorInfo, ImportRecord, ImportResult, InboxScanReport, InboxStatus } from '../lib/types';
import { PageTransition } from '../components/Page';
import { YouTubePlaylistPanel } from '../components/YouTubePlaylistPanel';

const AUDIO_FILE_PATTERN = /\.(mp3|m4a|aac|flac|wav|ogg|oga|opus|wma|aiff?)$/i;

type ItemStatus = 'queued' | 'importing' | 'imported' | 'duplicate' | 'failed' | 'skipped';

interface UploadItem {
  key: string;
  name: string;
  size: number;
  status: ItemStatus;
  result?: ImportResult;
  error?: ImportErrorInfo;
}

function describeApiError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return [error.message, error.recovery].filter(Boolean).join(' ');
  return fallback;
}

function filterAudioFiles(files: File[]): File[] {
  return files.filter((file) => AUDIO_FILE_PATTERN.test(file.name) && !file.name.startsWith('.'));
}

function summaryTitle(record: ImportRecord): string {
  if (record.status === 'cancelled') return 'Import stopped';
  if (record.status === 'failed') return 'Nothing was imported';
  if (record.status === 'partial' || record.needsReview > 0) return 'Import finished with a few things to check';
  return 'Import complete';
}

export function AddMusicPage() {
  const invalidateLibrary = useInvalidateLibrary();
  const showToast = useUiStore((state) => state.showToast);
  const openEditor = useUiStore((state) => state.openEditor);

  // ----- Local files -----
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const cancelRef = useRef(false);
  const itemsRef = useRef<HTMLDivElement | null>(null);
  const [items, setItems] = useState<UploadItem[]>([]);
  const [running, setRunning] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [summary, setSummary] = useState<ImportRecord | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  // ----- Inbox -----
  const [inboxStatus, setInboxStatus] = useState<InboxStatus | null>(null);
  const [inboxReport, setInboxReport] = useState<InboxScanReport | null>(null);
  const [inboxBusy, setInboxBusy] = useState(false);
  const [inboxError, setInboxError] = useState<string | null>(null);

  const loadInboxStatus = async () => {
    try {
      setInboxStatus(await api.inboxStatus());
    } catch {
      // The inbox status is informational; keep the rest of the page usable.
    }
  };

  useEffect(() => {
    void loadInboxStatus();
  }, []);

  const scanInboxNow = async () => {
    if (inboxBusy) return;
    setInboxBusy(true);
    setInboxError(null);
    try {
      const report = await api.inboxScan(false);
      setInboxReport(report);
      await loadInboxStatus();
      invalidateLibrary();
      if (report.copied > 0) {
        showToast(
          `Copied ${pluralize(report.copied, 'track')} from your inbox${report.needsReview > 0 ? `; ${report.needsReview} need review` : ''}.`,
          report.needsReview > 0 ? 'info' : 'success',
        );
      } else if (report.duplicates > 0) {
        showToast('Those inbox files are already in your library. Nothing was added.', 'info');
      } else if (report.failed > 0 || report.skipped > 0) {
        showToast('No new audio was copied. Read the messages in the inbox list.', 'error');
      } else {
        showToast('Your inbox is empty.', 'info');
      }
    } catch (err) {
      setInboxError(describeApiError(err, 'The inbox could not be scanned. Try again.'));
    } finally {
      setInboxBusy(false);
    }
  };

  // ----- YouTube link -----
  const [url, setUrl] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkResult, setLinkResult] = useState<ImportResult | null>(null);

  useEffect(() => {
    const folderInput = folderInputRef.current;
    if (folderInput) {
      folderInput.setAttribute('webkitdirectory', '');
      folderInput.setAttribute('directory', '');
    }
  }, []);

  const processedCount = useMemo(
    () => items.filter((item) => item.status === 'imported' || item.status === 'duplicate' || item.status === 'failed').length,
    [items],
  );
  const currentItem = items.find((item) => item.status === 'importing');
  const progressPct = items.length > 0 ? Math.round((processedCount / items.length) * 100) : 0;

  const startUpload = async (incoming: File[]) => {
    if (running) return;
    const files = filterAudioFiles(incoming);
    if (files.length === 0) {
      showToast('No audio files were found. Choose MP3, FLAC, WAV, M4A, OGG, Opus, WMA, or AIFF files.', 'error');
      return;
    }
    cancelRef.current = false;
    setCancelling(false);
    setSummary(null);
    setRunError(null);
    const stamp = Date.now();
    setItems(files.map((file, index) => ({ key: `${stamp}-${index}-${file.name}`, name: file.name, size: file.size, status: 'queued' })));
    setRunning(true);

    let importId: string | null = null;
    if (files.length > 200) {
      showToast('That is a lot of files for one batch. Import up to 200 at a time so progress stays easy to follow.', 'error');
    }
    const batch = files.slice(0, 200);
    if (batch.length !== files.length) {
      setItems((current) => current.slice(0, 200));
    }

    try {
      const record = await api.createImport('local', batch.length);
      importId = record.id;

      for (let index = 0; index < batch.length; index += 1) {
        if (cancelRef.current) break;
        setItems((current) => current.map((item, i) => (i === index ? { ...item, status: 'importing' } : item)));
        try {
          const result = await api.importFile(record.id, batch[index]);
          setItems((current) => current.map((item, i) => (i === index ? { ...item, status: result.status, result, error: result.error } : item)));
        } catch (err) {
          const error: ImportErrorInfo =
            err instanceof ApiError
              ? { code: err.code, message: err.message, recovery: err.recovery }
              : {
                  code: 'upload_failed',
                  message: 'This file could not be uploaded.',
                  recovery: 'Check that the file is readable, then try importing it again. Nothing was added for this file.',
                };
          setItems((current) => current.map((item, i) => (i === index ? { ...item, status: 'failed', error } : item)));
        }
      }

      const wasCancelled = cancelRef.current;
      if (wasCancelled) {
        setItems((current) =>
          current.map((item) =>
            item.status === 'queued'
              ? {
                  ...item,
                  status: 'skipped',
                  error: {
                    code: 'cancelled',
                    message: 'Stopped before this file was imported.',
                    recovery: 'Choose the files again when you are ready to import them.',
                  },
                }
              : item,
          ),
        );
      }

      const finished = await api.finishImport(record.id, { cancelled: wasCancelled });
      setSummary(finished);
      invalidateLibrary();

      if (finished.imported > 0) {
        showToast(
          `Imported ${pluralize(finished.imported, 'track')}${finished.duplicates > 0 ? `, ${finished.duplicates} already in your library` : ''}${finished.failed > 0 ? `, ${finished.failed} failed` : ''}.`,
          finished.failed > 0 || finished.needsReview > 0 ? 'info' : 'success',
        );
      } else if (finished.duplicates > 0) {
        showToast('Those files are already in your library. Nothing was added.', 'info');
      } else if (!wasCancelled) {
        showToast('Nothing was imported. Check the messages under each file.', 'error');
      }
    } catch (err) {
      if (importId) {
        try {
          await api.finishImport(importId, { cancelled: true });
        } catch {
          // Best-effort close of the import record.
        }
      }
      setRunError(describeApiError(err, 'The import could not be started. Try again.'));
      setItems((current) =>
        current.map((item) =>
          item.status === 'queued' || item.status === 'importing'
            ? {
                ...item,
                status: 'failed',
                error: {
                  code: 'import_failed',
                  message: 'This file was not imported.',
                  recovery: 'Start the import again. Nothing was added for this file.',
                },
              }
            : item,
        ),
      );
    } finally {
      setRunning(false);
      setCancelling(false);
    }
  };

  const handleFileInput = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    void startUpload(files);
  };

  const handleFolderInput = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    void startUpload(files);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    if (running) return;
    const files = Array.from(event.dataTransfer.files ?? []);
    void startUpload(files);
  };

  const requestCancel = () => {
    cancelRef.current = true;
    setCancelling(true);
  };

  const resetLocal = () => {
    setItems([]);
    setSummary(null);
    setRunError(null);
  };

  const submitLink = async (event: FormEvent) => {
    event.preventDefault();
    if (linkBusy) return;
    if (!url.trim()) {
      setLinkError('Paste a YouTube video link first.');
      return;
    }
    if (!confirmed) {
      setLinkError('Confirm that you own this recording or have permission to download it before importing.');
      return;
    }
    setLinkBusy(true);
    setLinkError(null);
    setLinkResult(null);
    let importId: string | null = null;
    try {
      const record = await api.createImport('youtube', 1);
      importId = record.id;
      const result = await api.importLink(record.id, url.trim(), true);
      await api.finishImport(record.id, {});
      setLinkResult(result);
      invalidateLibrary();
      if (result.status === 'imported') {
        setUrl('');
        setConfirmed(false);
        showToast(
          result.track?.needsReview
            ? `Imported “${result.track.title}”. It is flagged for a quick metadata check.`
            : `Imported ${result.track ? `“${result.track.title}”` : 'the link'}.`,
          result.track?.needsReview ? 'info' : 'success',
        );
      } else if (result.status === 'duplicate') {
        setConfirmed(false);
        showToast('That audio is already in your library.', 'info');
      } else {
        showToast('The link could not be imported. Read the message for the next step.', 'error');
      }
    } catch (err) {
      if (importId) {
        try {
          await api.finishImport(importId, { cancelled: true });
        } catch {
          // Best-effort close of the import record.
        }
      }
      setLinkError(describeApiError(err, 'The link could not be imported. Check the address and try again.'));
    } finally {
      setLinkBusy(false);
    }
  };

  return (
    <PageTransition>
      <header className="mb-7">
        <div className="eyebrow mb-2">Import</div>
        <h1 className="page-title" data-testid="page-title">
          Add music
        </h1>
        <p className="mt-2 max-w-3xl text-[14px] leading-relaxed text-soft">
          Import audio you own from this PC, or bring in a single YouTube video you have permission to download. Files are copied into your own
          library folder, so your originals stay where they are.
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        {/* ---------- From this PC ---------- */}
        <section className="panel flex flex-col gap-5 p-5 sm:p-6" aria-labelledby="local-import-heading">
          <div>
            <div className="flex items-center gap-2 text-glow">
              <UploadCloud size={18} aria-hidden="true" />
              <span className="eyebrow text-glow">Step 1</span>
            </div>
            <h2 className="section-title mt-2" id="local-import-heading">
              From this PC
            </h2>
            <p className="mt-1.5 text-[14px] leading-relaxed text-glow">
              MP3, FLAC, WAV, M4A, OGG, Opus, WMA, and AIFF are supported. Original formats are kept, so FLAC and WAV stay lossless. If you turn on
              MP3 conversion in Settings, non-MP3 files become MP3 copies instead. Duplicate files are skipped automatically.
            </p>
          </div>

          <div
            className={clsx('dropzone flex flex-col items-center px-4 py-7 text-center', dragOver && 'is-over')}
            onDragOver={(event) => {
              event.preventDefault();
              if (!running) setDragOver(true);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false);
            }}
            onDrop={handleDrop}
            data-testid="dropzone"
          >
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full border border-line bg-raised">
              <Upload size={20} className="text-glow" aria-hidden="true" />
            </div>
            <p className="text-[14px] font-semibold text-ink">Drop audio files or a folder here</p>
            <p className="mt-1 text-[12px] text-glow">or choose them from your PC</p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => fileInputRef.current?.click()}
                disabled={running}
                data-testid="choose-files"
              >
                <FileAudio size={16} aria-hidden="true" />
                Choose files
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => folderInputRef.current?.click()}
                disabled={running}
                data-testid="choose-folder"
              >
                <FolderOpen size={16} aria-hidden="true" />
                Choose folder
              </button>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".mp3,.m4a,.aac,.flac,.wav,.ogg,.oga,.opus,.wma,.aiff,.aif,audio/*"
              className="sr-only"
              onChange={handleFileInput}
              aria-label="Choose audio files to import"
              data-testid="file-input"
              tabIndex={-1}
            />
            <input
              ref={folderInputRef}
              type="file"
              multiple
              className="sr-only"
              onChange={handleFolderInput}
              aria-label="Choose a folder of audio files to import"
              data-testid="folder-input"
              tabIndex={-1}
            />
          </div>

          {runError ? (
            <div className="flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2.5 text-[14px] text-rose" role="alert">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>{runError}</span>
            </div>
          ) : null}

          {items.length > 0 ? (
            <div className="flex flex-col gap-3" ref={itemsRef}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-mono text-[12px] text-glow" role="status" aria-live="polite">
                  {running
                    ? cancelling
                      ? 'Stopping after the current file finishes…'
                      : currentItem
                        ? `Importing ${Math.min(processedCount + 1, items.length)} of ${items.length}: ${currentItem.name}`
                        : `Preparing ${items.length} files…`
                    : summary
                      ? summaryTitle(summary)
                      : `${pluralize(items.length, 'file')} ready`}
                </div>
                {running ? (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={requestCancel} disabled={cancelling} data-testid="cancel-import">
                    <X size={14} aria-hidden="true" />
                    {cancelling ? 'Stopping…' : 'Stop import'}
                  </button>
                ) : summary ? (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={resetLocal}>
                    Add more files
                  </button>
                ) : null}
              </div>

              <div
                className="progress-bar"
                role="progressbar"
                aria-label="Import progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressPct}
              >
                <span style={{ width: `${progressPct}%` }} />
              </div>

              <ul className="flex flex-col gap-1.5" data-testid="import-items">
                {items.map((item) => {
                  const track = item.result?.track ?? item.result?.existingTrack;
                  return (
                    <li
                      key={item.key}
                      className="rounded-[8px] border border-line bg-ground px-3 py-2.5"
                      data-testid="import-item"
                      data-status={item.status}
                    >
                      <div className="flex items-start gap-3">
                        <span className="mt-0.5 shrink-0">
                          {item.status === 'imported' ? (
                            <CheckCircle2 size={18} className="text-glow" aria-hidden="true" />
                          ) : item.status === 'duplicate' ? (
                            <Copy size={18} className="text-glow" aria-hidden="true" />
                          ) : item.status === 'failed' ? (
                            <AlertCircle size={18} className="text-rose" aria-hidden="true" />
                          ) : item.status === 'importing' ? (
                            <LoaderCircle size={18} className="spin text-glow" aria-hidden="true" />
                          ) : (
                            <FileAudio size={18} className="text-soft" aria-hidden="true" />
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                            <span className="min-w-0 break-words text-[14px] font-medium text-ink">{track && item.status !== 'duplicate' ? track.title : item.name}</span>
                            <span className="shrink-0 font-mono text-[12px] text-glow">
                              {item.status === 'queued'
                                ? 'Queued'
                                : item.status === 'importing'
                                  ? 'Importing'
                                  : item.status === 'skipped'
                                    ? 'Not started'
                                    : item.status === 'imported'
                                      ? 'Imported'
                                      : item.status === 'duplicate'
                                        ? 'Already in library'
                                        : 'Not imported'}
                            </span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-glow">
                            {track && item.status !== 'duplicate' ? (
                              <span className="truncate">
                                {track.artist}
                                {track.album ? ` / ${track.album}` : ''}
                              </span>
                            ) : item.status === 'duplicate' && track ? (
                              <span className="truncate">Matches “{track.title}” by {track.artist}</span>
                            ) : (
                              <span className="truncate">{item.name}</span>
                            )}
                            <span className="font-mono">{formatBytes(item.size)}</span>
                            {item.result?.autoFixed ? <span className="badge badge-glow">Tags auto-filled</span> : null}
                            {item.result?.track?.needsReview ? <span className="badge badge-glow">Needs review</span> : null}
                          </div>
                          {item.error ? (
                            <div className="mt-1.5 text-[12px] leading-relaxed text-rose" role="note">
                              {item.error.message} {item.error.recovery}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <div className="flex items-start gap-3 rounded-[8px] border border-line bg-raised px-3 py-3 text-[12px] leading-relaxed text-glow">
              <ShieldCheck size={16} className="mt-0.5 shrink-0 text-glow" aria-hidden="true" />
              <span>
                Imported copies live in your Galaxy library folder. If an import fails, nothing partial is left behind and the list tells you what to do
                next.
              </span>
            </div>
          )}

          {summary ? (
            <div className="panel-raised flex flex-col gap-4 px-4 py-4" data-testid="import-summary" data-status={summary.status}>
              <div>
                <h3 className="text-[16px] font-semibold text-ink">{summaryTitle(summary)}</h3>
                <p className="mt-1 text-[14px] text-glow">
                  {summary.status === 'cancelled'
                    ? 'The import stopped early. Everything listed as imported is safely in your library.'
                    : summary.status === 'failed'
                      ? 'None of the files were added. Each message above explains how to recover.'
                      : `${summary.imported} imported, ${summary.duplicates} already in your library, ${summary.failed} not imported.`}
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  { label: 'Imported', value: summary.imported },
                  { label: 'Duplicates', value: summary.duplicates },
                  { label: 'Failed', value: summary.failed },
                  { label: 'Needs review', value: summary.needsReview },
                ].map((cell) => (
                  <div key={cell.label} className="rounded-[8px] border border-line bg-ground px-3 py-2">
                    <div className="font-mono text-[20px] leading-tight text-ink">{cell.value}</div>
                    <div className="mt-0.5 font-mono text-[12px] text-glow">{cell.label}</div>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap gap-3">
                {summary.needsReview > 0 ? (
                  <Link to="/?filter=review" className="btn btn-primary btn-sm">
                    Review flagged tracks
                    <ArrowRight size={14} aria-hidden="true" />
                  </Link>
                ) : summary.imported > 0 ? (
                  <Link to="/" className="btn btn-primary btn-sm">
                    Open library
                    <ArrowRight size={14} aria-hidden="true" />
                  </Link>
                ) : null}
                {summary.needsReview > 0 && summary.imported > 0 ? (
                  <Link to="/" className="btn btn-secondary btn-sm">
                    Open library
                  </Link>
                ) : null}
              </div>
            </div>
          ) : null}
        </section>

        {/* ---------- From a YouTube link ---------- */}
        <section className="panel flex h-fit flex-col gap-5 p-5 sm:p-6" aria-labelledby="link-import-heading">
          <div>
            <div className="flex items-center gap-2 text-glow">
              <Link2 size={18} aria-hidden="true" />
              <span className="eyebrow text-glow">Step 2</span>
            </div>
            <h2 className="section-title mt-2" id="link-import-heading">
              From a YouTube link
            </h2>
            <p className="mt-1.5 text-[14px] leading-relaxed text-glow">
              Bring in one video at a time. Paste a single video link, confirm you have the right to download it, and Galaxy saves an audio copy in your
              library.
            </p>
          </div>

          <ul className="flex flex-col gap-2 text-[12px] leading-relaxed text-glow">
            <li className="flex items-start gap-2">
              <Check size={14} className="mt-0.5 shrink-0 text-glow" aria-hidden="true" />
              Single video links from youtube.com, music.youtube.com, or youtu.be only. Playlists, channels, and search pages are rejected.
            </li>
            <li className="flex items-start gap-2">
              <Check size={14} className="mt-0.5 shrink-0 text-glow" aria-hidden="true" />
              Only download audio you own or have explicit permission to use. Galaxy does not bypass purchases, subscriptions, or regional locks.
            </li>
            <li className="flex items-start gap-2">
              <Check size={14} className="mt-0.5 shrink-0 text-glow" aria-hidden="true" />
              The source link is kept with the track so you can trace where it came from.
            </li>
          </ul>

          <form onSubmit={submitLink} className="flex flex-col gap-4" noValidate>
            <div>
              <label className="label" htmlFor="youtube-url">
                YouTube video link
              </label>
              <input
                id="youtube-url"
                type="url"
                inputMode="url"
                className="field"
                placeholder="https://www.youtube.com/watch?v=..."
                value={url}
                onChange={(event) => {
                  setUrl(event.target.value);
                  if (linkError) setLinkError(null);
                }}
                disabled={linkBusy}
                autoComplete="off"
                spellCheck={false}
                data-testid="youtube-url"
              />
            </div>

            <div className="flex items-start gap-3">
              <RadixCheckbox.Root
                id="link-permission"
                className="checkbox-root mt-0.5"
                checked={confirmed}
                onCheckedChange={(value) => {
                  setConfirmed(value === true);
                  if (linkError) setLinkError(null);
                }}
                disabled={linkBusy}
                data-testid="link-confirm"
              >
                <RadixCheckbox.Indicator>
                  <Check size={13} aria-hidden="true" />
                </RadixCheckbox.Indicator>
              </RadixCheckbox.Root>
              <label htmlFor="link-permission" className="cursor-pointer text-[14px] leading-relaxed text-ink">
                I own this recording or have permission from the rights holder to download it for my personal library.
              </label>
            </div>

            {linkError ? (
              <div className="flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2.5 text-[14px] text-rose" role="alert" data-testid="link-error">
                <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>{linkError}</span>
              </div>
            ) : null}

            <button type="submit" className="btn btn-secondary w-full" disabled={linkBusy || !url.trim() || !confirmed} data-testid="import-link">
              {linkBusy ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />}
              {linkBusy ? 'Downloading and importing…' : 'Import link'}
            </button>
          </form>

          <div aria-live="polite">
            {linkResult ? (
              <div
                className={clsx(
                  'rounded-[12px] border px-4 py-3.5',
                  linkResult.status === 'failed' ? 'border-line bg-raised' : 'border-line bg-raised',
                )}
                data-testid="link-result"
                data-status={linkResult.status}
              >
                <div className="flex items-start gap-3">
                  {linkResult.status === 'imported' ? (
                    <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-glow" aria-hidden="true" />
                  ) : linkResult.status === 'duplicate' ? (
                    <Copy size={18} className="mt-0.5 shrink-0 text-glow" aria-hidden="true" />
                  ) : (
                    <Link2Off size={18} className="mt-0.5 shrink-0 text-rose" aria-hidden="true" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] font-semibold text-ink">
                      {linkResult.status === 'imported'
                        ? `Imported “${linkResult.track?.title || 'track'}”`
                        : linkResult.status === 'duplicate'
                          ? 'Already in your library'
                          : 'This link could not be imported'}
                    </div>
                    {linkResult.status === 'imported' && linkResult.track ? (
                      <>
                        <div className="mt-0.5 text-[12px] text-glow">
                          {linkResult.track.artist}
                          {linkResult.track.album ? ` / ${linkResult.track.album}` : ''}
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          {linkResult.track.needsReview ? <span className="badge badge-glow">Needs review</span> : null}
                          {linkResult.autoFixed ? <span className="badge badge-glow">Tags auto-filled</span> : null}
                          {linkResult.track.needsReview ? (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => linkResult.track && openEditor(linkResult.track.id)}
                            >
                              Check metadata
                            </button>
                          ) : null}
                        </div>
                      </>
                    ) : linkResult.status === 'duplicate' && linkResult.existingTrack ? (
                      <div className="mt-0.5 text-[12px] text-glow">
                        Matches “{linkResult.existingTrack.title}” by {linkResult.existingTrack.artist}. Nothing was added twice.
                      </div>
                    ) : linkResult.error ? (
                      <div className="mt-1 text-[12px] leading-relaxed text-rose" role="note">
                        {linkResult.error.message} {linkResult.error.recovery}
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          <div className="flex items-start gap-3 rounded-[8px] border border-line bg-raised px-3 py-3 text-[12px] leading-relaxed text-glow">
            <ShieldCheck size={16} className="mt-0.5 shrink-0 text-glow" aria-hidden="true" />
            <span>
              Link imports run on this PC with yt-dlp and ffmpeg. If a site blocks the download or the link is not permitted, nothing is added and the
              message tells you why.
            </span>
          </div>
        </section>

        {/* ---------- Inbox ---------- */}
        <section className="panel flex flex-col gap-4 p-5 sm:p-6 lg:col-span-2" aria-labelledby="inbox-heading" data-testid="inbox-panel">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-glow">
                <Inbox size={18} aria-hidden="true" />
                <span className="eyebrow text-glow">Automatic</span>
              </div>
              <h2 className="section-title mt-2" id="inbox-heading">
                From your inbox
              </h2>
              <p className="mt-1.5 max-w-3xl text-[14px] leading-relaxed text-glow">
                Drop audio files into your inbox folder. Galaxy copies each one into your library, cleans messy file names, flags uncertain tags for
                review, and leaves your originals untouched.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn btn-secondary" onClick={() => void scanInboxNow()} disabled={inboxBusy} data-testid="inbox-scan-now">
                {inboxBusy ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <RefreshCw size={16} aria-hidden="true" />}
                {inboxBusy ? 'Scanning…' : 'Scan inbox now'}
              </button>
              <Link to="/review" className="btn btn-ghost">
                Review queue
                <ArrowRight size={14} aria-hidden="true" />
              </Link>
            </div>
          </div>

          {inboxStatus ? (
            <dl className="grid gap-2 text-[12px] sm:grid-cols-[120px_minmax(0,1fr)] sm:gap-x-4">
              <dt className="font-mono text-glow">Inbox folder</dt>
              <dd className="break-all font-mono text-ink" data-testid="inbox-folder">
                {inboxStatus.folder}
              </dd>
              <dt className="font-mono text-glow">Watcher</dt>
              <dd className="font-mono text-ink" data-testid="inbox-watcher-state">
                {inboxStatus.enabled ? (inboxStatus.active ? 'On: new files are copied after a short pause' : 'On (starting)') : 'Off: scan by hand, or turn the watcher on in Settings'}
              </dd>
            </dl>
          ) : null}

          {inboxError ? (
            <div className="flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2.5 text-[14px] text-rose" role="alert" data-testid="inbox-error">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>{inboxError}</span>
            </div>
          ) : null}

          {inboxReport ? (
            <div className="flex flex-col gap-3" data-testid="inbox-report">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {[
                  { label: 'Copied', value: inboxReport.copied },
                  { label: 'Duplicates', value: inboxReport.duplicates },
                  { label: 'Needs review', value: inboxReport.needsReview },
                  { label: 'Failed', value: inboxReport.failed },
                  { label: 'Skipped', value: inboxReport.skipped },
                ].map((cell) => (
                  <div key={cell.label} className="rounded-[8px] border border-line bg-ground px-3 py-2">
                    <div className="font-mono text-[20px] leading-tight text-ink">{cell.value}</div>
                    <div className="mt-0.5 font-mono text-[12px] text-glow">{cell.label}</div>
                  </div>
                ))}
              </div>
              {inboxReport.items.length === 0 ? (
                <p className="text-[14px] text-glow">No audio files were found in {inboxReport.folder}.</p>
              ) : (
                <ul className="flex max-h-64 flex-col gap-1.5 overflow-y-auto" data-testid="inbox-report-items">
                  {inboxReport.items.map((item) => (
                    <li
                      key={item.file}
                      className="rounded-[8px] border border-line bg-ground px-3 py-2.5"
                      data-testid="inbox-report-item"
                      data-status={item.status}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                        <span className="min-w-0 break-words text-[14px] font-medium text-ink">
                          {item.status === 'imported' && item.title ? item.title : item.file}
                        </span>
                        <span className="shrink-0 font-mono text-[12px] text-glow">
                          {item.status === 'imported'
                            ? `Copied${item.needsReview ? ' / needs review' : item.autoApplied ? ' / tags auto-filled' : ''}`
                            : item.status === 'duplicate'
                              ? 'Already in library'
                              : item.status === 'skipped'
                                ? 'Skipped'
                                : item.status === 'would_import' || item.status === 'would_import_review'
                                  ? 'Would copy'
                                  : 'Not copied'}
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-glow">
                        {item.status === 'imported' || item.status.startsWith('would_import') ? (
                          <span className="truncate">
                            {item.artist}
                            {item.album ? ` / ${item.album}` : ''}
                          </span>
                        ) : (
                          <span className="truncate">{item.file}</span>
                        )}
                        {item.confidence != null ? <span className="badge badge-glow">Confidence {item.confidence}</span> : null}
                      </div>
                      {item.message ? (
                        <div className={clsx('mt-1.5 text-[12px] leading-relaxed', item.status === 'failed' ? 'text-rose' : 'text-glow')} role="note">
                          {item.message} {item.recovery || ''}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </section>
      </div>
      <YouTubePlaylistPanel />
    </PageTransition>
  );
}
