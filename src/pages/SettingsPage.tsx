import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as RadixSwitch from '@radix-ui/react-switch';
import {
  Activity,
  AlertTriangle,
  Database,
  Download,
  FolderInput,
  FolderOpen,
  HardDrive,
  Inbox,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { LIBRARY_KEY, SETTINGS_KEY } from '../lib/queries';
import { useUiStore } from '../lib/uiStore';
import type { DoctorReport, EnrichmentStatus, InboxScanReport, SettingsData, StorageBudgetData } from '../lib/types';
import { budgetInputError, formatGb, formatGbRange } from '../lib/upgrade';
import { AppDialog } from '../components/Dialog';
import { McpPanel } from '../components/McpPanel';
import { PageTransition } from '../components/Page';
import { ErrorState, LoadingState } from '../components/States';

function apiMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return [error.message, error.recovery].filter(Boolean).join(' ');
  return fallback;
}

export function SettingsPage() {
  const queryClient = useQueryClient();
  const showToast = useUiStore((state) => state.showToast);
  const { data: settings, isPending, isError, error, refetch } = useQuery<SettingsData>({
    queryKey: SETTINGS_KEY,
    queryFn: api.settings,
    staleTime: 30_000,
  });
  const enrichment = useQuery<EnrichmentStatus>({
    queryKey: ['enrichment-status'],
    queryFn: api.enrichmentStatus,
    staleTime: 10_000,
    retry: false,
  });
  const runEnrichment = useMutation({
    mutationFn: () => api.runEnrichment({ limit: 1000 }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['enrichment-status'] });
      void queryClient.invalidateQueries({ queryKey: ['reviews'] });
      void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
      showToast(`Enrichment batch ${result.batchId}: ${result.processed} of ${result.total} tracks processed, ${result.appliedFields} fields applied, ${result.queuedFields} queued for review${result.failed ? `, ${result.failed} failed` : ''}.`, result.failed ? 'error' : 'success');
    },
    onError: (err: unknown) => showToast(apiMessage(err, 'Enrichment could not run. Try again.'), 'error'),
  });
  const doctor = useQuery<DoctorReport>({
    queryKey: ['doctor'],
    queryFn: api.doctor,
    staleTime: 10_000,
    retry: false,
  });
  const storageBudget = useQuery<StorageBudgetData>({
    queryKey: ['storage-budget'],
    queryFn: api.storageBudget,
    staleTime: 10_000,
    retry: false,
  });

  const [moveOpen, setMoveOpen] = useState(false);
  const [nextPath, setNextPath] = useState('');
  const [moveError, setMoveError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [inboxPath, setInboxPath] = useState('');
  const [inboxError, setInboxError] = useState<string | null>(null);
  const [inboxReport, setInboxReport] = useState<InboxScanReport | null>(null);
  const [budgetInput, setBudgetInput] = useState('0');
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [researchLane, setResearchLane] = useState<'local' | 'cloud' | 'none'>('local');
  const [researchEndpoint, setResearchEndpoint] = useState('http://127.0.0.1:11434');
  const [researchModel, setResearchModel] = useState('');
  const [researchCloudModel, setResearchCloudModel] = useState('qwen/qwen3-8b');
  const [researchCloudKey, setResearchCloudKey] = useState('');
  const [researchTrackCap, setResearchTrackCap] = useState('10');
  const [researchBatchCap, setResearchBatchCap] = useState('100');
  const [researchError, setResearchError] = useState<string | null>(null);

  useEffect(() => {
    if (settings) setInboxPath(settings.inboxDir);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.inboxDir]);

  useEffect(() => {
    if (settings?.storageBudgetGb !== undefined) setBudgetInput(String(settings.storageBudgetGb));
  }, [settings?.storageBudgetGb]);

  useEffect(() => {
    if (!settings) return;
    setResearchLane(settings.researchLane || 'local');
    setResearchEndpoint(settings.researchEndpoint || 'http://127.0.0.1:11434');
    setResearchModel(settings.researchModel || '');
    setResearchCloudModel(settings.researchCloudModel || 'qwen/qwen3-8b');
    setResearchTrackCap(String(settings.researchTrackCapCents ?? 10));
    setResearchBatchCap(String(settings.researchBatchCapCents ?? 100));
  }, [settings]);

  const budgetMutation = useMutation({
    mutationFn: (gb: number) => api.updateSettings({ storageBudgetGb: gb }),
    onSuccess: (updated) => {
      queryClient.setQueryData(SETTINGS_KEY, updated);
      void queryClient.invalidateQueries({ queryKey: ['storage-budget'] });
      setBudgetError(null);
      const gb = updated.storageBudgetGb ?? 0;
      showToast(
        gb > 0
          ? `Warning budget saved at ${gb} GB. This only warns and never blocks imports, playback or upgrades.`
          : 'Storage warning budget turned off. Nothing is blocked.',
        'success',
      );
    },
    onError: (err: unknown) => setBudgetError(apiMessage(err, 'The warning budget could not be saved. Enter a number of GB, for example 250.')),
  });

  const submitBudget = (event: FormEvent) => {
    event.preventDefault();
    const problem = budgetInputError(budgetInput);
    if (problem) {
      setBudgetError(problem);
      return;
    }
    setBudgetError(null);
    budgetMutation.mutate(Number(budgetInput.trim()));
  };

  const researchMutation = useMutation({
    mutationFn: () => {
      const trackCap = Number(researchTrackCap);
      const batchCap = Number(researchBatchCap);
      if (!Number.isFinite(trackCap) || trackCap < 0 || trackCap > 10000) throw new ApiError('Enter a per-track cost cap of 0 or more cents.', 'invalid', 'Use a number of cents, for example 10. Use 0 to block cloud requests.', 0);
      if (!Number.isFinite(batchCap) || batchCap < 0 || batchCap > 10000) throw new ApiError('Enter a batch cost cap of 0 or more cents.', 'invalid', 'Use a number of cents, for example 100. Use 0 to block cloud requests.', 0);
      const patch: Parameters<typeof api.updateSettings>[0] = {
        researchLane,
        researchEndpoint: researchEndpoint.trim(),
        researchModel: researchModel.trim(),
        researchCloudModel: researchCloudModel.trim(),
        researchTrackCapCents: trackCap,
        researchBatchCapCents: batchCap,
      };
      if (researchCloudKey.trim()) patch.researchCloudKey = researchCloudKey.trim();
      return api.updateSettings(patch);
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(SETTINGS_KEY, updated);
      setResearchCloudKey('');
      setResearchError(null);
      void queryClient.invalidateQueries({ queryKey: ['doctor'] });
      void queryClient.invalidateQueries({ queryKey: ['enrichment-status'] });
      showToast(
        updated.researchLane === 'none'
          ? 'Research lane set to no model. Deterministic rules and official sources still run.'
          : updated.researchLane === 'cloud'
            ? 'Research lane set to OpenRouter cloud. Requests stop at your cost caps.'
            : 'Research lane set to local model. Only a loopback endpoint on this PC is used.',
        'success',
      );
    },
    onError: (err: unknown) => setResearchError(apiMessage(err, 'The research settings could not be saved. Check the endpoint, model and cost caps.')),
  });

  const submitResearch = (event: FormEvent) => {
    event.preventDefault();
    setResearchError(null);
    researchMutation.mutate();
  };

  const inboxDirMutation = useMutation({
    mutationFn: (dir: string) => api.updateSettings({ inboxDir: dir }),
    onSuccess: (updated) => {
      queryClient.setQueryData(SETTINGS_KEY, updated);
      setInboxError(null);
      showToast(`Inbox folder saved: ${updated.inboxDir}`, 'success');
    },
    onError: (err: unknown) => setInboxError(apiMessage(err, 'The inbox folder could not be saved. Enter a full folder path.')),
  });

  const inboxWatcherMutation = useMutation({
    mutationFn: (enabled: boolean) => api.updateSettings({ inboxWatcher: enabled }),
    onSuccess: (updated) => {
      queryClient.setQueryData(SETTINGS_KEY, updated);
      showToast(updated.inboxWatcher ? 'Inbox watcher on. New files are copied after they finish writing.' : 'Inbox watcher off.', 'success');
    },
    onError: (err: unknown) => setInboxError(apiMessage(err, 'The inbox watcher setting could not be saved. Try again.')),
  });

  const inboxScanMutation = useMutation({
    mutationFn: () => api.inboxScan(false),
    onSuccess: (report) => {
      setInboxReport(report);
      setInboxError(null);
      void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
      showToast(
        report.copied > 0
          ? `Inbox scan copied ${report.copied} ${report.copied === 1 ? 'track' : 'tracks'}${report.needsReview > 0 ? `; ${report.needsReview} need review` : ''}.`
          : report.failed > 0 || report.skipped > 0
            ? 'Inbox scan finished with items to check.'
            : 'Inbox scan found nothing new to copy.',
        report.failed > 0 ? 'error' : 'success',
      );
    },
    onError: (err: unknown) => setInboxError(apiMessage(err, 'The inbox could not be scanned. Try again.')),
  });

  useEffect(() => {
    if (moveOpen && settings) {
      setNextPath(settings.libraryDir);
      setMoveError(null);
    }
  }, [moveOpen, settings]);

  const convertMutation = useMutation({
    mutationFn: (convertToMp3: boolean) => api.updateSettings({ convertToMp3 }),
    onSuccess: (updated) => {
      queryClient.setQueryData(SETTINGS_KEY, updated);
      showToast(updated.convertToMp3 ? 'Non-MP3 files will be converted to MP3 on import.' : 'Original formats will be kept in your library folder.', 'success');
    },
    onError: (err: unknown) => showToast(apiMessage(err, 'That setting could not be saved. Try again.'), 'error'),
  });

  const moveMutation = useMutation({
    mutationFn: (path: string) => api.moveLibraryFolder(path),
    onSuccess: (updated) => {
      queryClient.setQueryData(SETTINGS_KEY, updated);
      void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
      setMoveOpen(false);
      showToast(`Library folder moved. ${updated.moved} ${updated.moved === 1 ? 'file was' : 'files were'} relocated.`, 'success');
    },
    onError: (err: unknown) => setMoveError(apiMessage(err, 'The library folder could not be changed. Nothing was moved; try again.')),
  });

  const openFolderMutation = useMutation({
    mutationFn: (target: 'library' | 'data') => api.openFolder(target),
    onSuccess: (result) => showToast(result.opened ? `Opened ${result.path} in File Explorer.` : `Folder path: ${result.path}`, 'info'),
    onError: (err: unknown) => showToast(apiMessage(err, 'The folder could not be opened.'), 'error'),
  });

  const submitMove = (event: FormEvent) => {
    event.preventDefault();
    const clean = nextPath.trim();
    if (!clean) {
      setMoveError('Enter the full path of the folder where the library should live.');
      return;
    }
    setMoveError(null);
    moveMutation.mutate(clean);
  };

  const exportBackup = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const { blob, filename } = await api.backup();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.rel = 'noopener';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      showToast(`Backup download started: ${filename}`, 'success');
    } catch (err) {
      showToast(apiMessage(err, 'The backup could not be created. Try again.'), 'error');
    } finally {
      setExporting(false);
    }
  };

  if (isPending) {
    return (
      <PageTransition>
        <header className="mb-7">
          <div className="eyebrow mb-2">Preferences</div>
          <h1 className="page-title">Settings</h1>
        </header>
        <LoadingState label="Loading settings" />
      </PageTransition>
    );
  }

  if (isError || !settings) {
    return (
      <PageTransition>
        <header className="mb-7">
          <div className="eyebrow mb-2">Preferences</div>
          <h1 className="page-title">Settings</h1>
        </header>
        <ErrorState
          title="Settings could not be loaded"
          message={error instanceof ApiError ? error.message : 'Your settings could not be loaded.'}
          recovery={error instanceof ApiError ? error.recovery : 'Make sure the app is still running, then try again.'}
          onRetry={() => void refetch()}
        />
      </PageTransition>
    );
  }

  const moving = moveMutation.isPending;
  const moveCount = 'moved' in settings && typeof (settings as SettingsData & { moved?: number }).moved === 'number' ? (settings as SettingsData & { moved?: number }).moved : null;
  void moveCount;
  const research = doctor.data?.research;
  const researchReady = Boolean(research?.found && research?.modelFound);
  const researchStatusText = researchReady
    ? `Ready: ${research?.lane === 'cloud' ? 'cloud' : 'local'} model ${research?.model}${research?.lane === 'cloud' ? '' : ` at ${research?.endpoint}`}. Strict JSON schema, low temperature, one retry.`
    : research?.lane === 'none' || (!research && researchLane === 'none')
      ? 'Degraded: no model lane selected. Research is unavailable. Deterministic rules and official sources still run.'
      : research?.lane === 'cloud' || (!research && researchLane === 'cloud')
        ? `Degraded: cloud lane is not ready (${research?.error || 'missing key or model'}). Deterministic rules and official sources still run.`
        : `Degraded: local model lane is not ready (${research?.error || 'no endpoint detected'}). Deterministic rules and official sources still run.`;

  return (
    <PageTransition>
      <header className="mb-7">
        <div className="eyebrow mb-2">Preferences</div>
        <h1 className="page-title" data-testid="page-title">
          Settings
        </h1>
        <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-soft">
          Everything here affects only this PC. Your library lives in a normal folder you can open, move, and back up.
        </p>
      </header>

      <div className="flex max-w-4xl flex-col gap-6">
        {/* Storage */}
        <section className="panel px-5 py-5 sm:px-6" aria-labelledby="storage-heading">
          <div className="flex items-center gap-2 text-glow">
            <HardDrive size={18} aria-hidden="true" />
            <h2 className="section-title" id="storage-heading">
              Storage
            </h2>
          </div>
          <p className="mt-1.5 text-[14px] leading-relaxed text-glow">
            Your library folder holds the managed audio files. The catalog and covers stay in the app data folder.
          </p>

          <div className="mt-5 flex flex-col gap-5">
            <div>
              <div className="label">Library folder</div>
              <div className="rounded-[8px] border border-line bg-ground px-3 py-2.5 font-mono text-[12px] leading-relaxed break-all text-ink" data-testid="library-dir">
                {settings.libraryDir}
              </div>
              <div className="mt-3 flex flex-wrap gap-3">
                <button type="button" className="btn btn-secondary" onClick={() => setMoveOpen(true)} data-testid="open-change-folder">
                  <FolderInput size={16} aria-hidden="true" />
                  Change folder
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => openFolderMutation.mutate('library')}
                  disabled={openFolderMutation.isPending}
                >
                  <FolderOpen size={16} aria-hidden="true" />
                  Open folder
                </button>
              </div>
              <p className="mt-2 text-[12px] leading-relaxed text-glow">
                Changing the folder moves every managed track and its folders to the new location. If anything cannot be moved, the change is rolled
                back.
              </p>
            </div>

            <div className="h-px bg-line" />

            <div>
              <div className="flex items-center gap-2 text-[14px] font-semibold text-ink">
                <Database size={16} className="text-glow" aria-hidden="true" />
                Catalog and covers
              </div>
              <dl className="mt-2 grid gap-2 text-[12px] sm:grid-cols-[120px_minmax(0,1fr)] sm:gap-x-4">
                <dt className="font-mono text-glow">Data folder</dt>
                <dd className="break-all font-mono text-ink" data-testid="data-dir">
                  {settings.dataDir}
                </dd>
                <dt className="font-mono text-glow">Catalog file</dt>
                <dd className="break-all font-mono text-ink">{settings.databasePath}</dd>
                <dt className="font-mono text-glow">Covers folder</dt>
                <dd className="break-all font-mono text-ink">{settings.coversDir}</dd>
              </dl>
              <div className="mt-3">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => openFolderMutation.mutate('data')}
                  disabled={openFolderMutation.isPending}
                >
                  <FolderOpen size={15} aria-hidden="true" />
                  Open data folder
                </button>
              </div>
            </div>
          </div>
        </section>


        {/* Storage budget */}
        <section className="panel min-w-0 px-5 py-5 sm:px-6" aria-labelledby="storage-budget-heading" data-testid="storage-budget-panel">
          <div className="flex items-center gap-2 text-glow">
            <HardDrive size={18} aria-hidden="true" />
            <h2 className="section-title" id="storage-budget-heading">
              Storage budget
            </h2>
          </div>
          <p className="mt-1.5 text-[14px] leading-relaxed text-glow">
            Library size by quality label, fixed projections for a 1000 track library, the projected upgrade size for the current queue, and a warning
            budget you set. The budget only warns; it never blocks imports, playback or upgrades.
          </p>
          {storageBudget.isPending ? (
            <p className="mt-3 flex items-center gap-2 text-[13px] text-glow" role="status">
              <LoaderCircle size={15} className="spin" aria-hidden="true" />
              Reading library sizes and archive folder…
            </p>
          ) : storageBudget.isError || !storageBudget.data ? (
            <p className="mt-3 text-[13px] leading-relaxed text-glow" data-testid="storage-budget-error">
              The storage budget could not be read. The storage panel above still works.
            </p>
          ) : (
            <div className="mt-3 flex flex-col gap-4">
              <div className="grid gap-3 sm:grid-cols-3" data-testid="storage-budget-summary">
                <div className="min-w-0 rounded-[8px] border border-line bg-ground px-3 py-2.5">
                  <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-glow">Library size</div>
                  <div className="mt-1 font-mono text-[20px] leading-none text-ink" data-testid="storage-budget-total">
                    {formatGb(storageBudget.data.gb)}
                  </div>
                  <div className="mt-1 text-[12px] text-glow">{storageBudget.data.tracks} tracks</div>
                </div>
                <div className="min-w-0 rounded-[8px] border border-line bg-ground px-3 py-2.5">
                  <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-glow">Archive folder</div>
                  <div className="mt-1 font-mono text-[20px] leading-none text-ink" data-testid="storage-budget-archive">
                    {formatGb(storageBudget.data.archive.gb)}
                  </div>
                  <div className="mt-1 text-[12px] leading-relaxed text-glow">
                    {storageBudget.data.archive.files} {storageBudget.data.archive.files === 1 ? 'file' : 'files'} kept. Never a silent delete.
                  </div>
                </div>
                <div className="min-w-0 rounded-[8px] border border-line bg-ground px-3 py-2.5">
                  <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-glow">Warning budget</div>
                  <div className="mt-1 font-mono text-[20px] leading-none text-ink" data-testid="storage-budget-budget">
                    {storageBudget.data.budgetGb > 0 ? formatGb(storageBudget.data.budgetGb) : 'Off'}
                  </div>
                  <div className="mt-1 text-[12px] leading-relaxed text-glow">Warn only. Never blocks.</div>
                </div>
              </div>

              <div>
                <h3 className="text-[14px] font-semibold text-ink">Library size by label</h3>
                <ul className="mt-2 grid gap-px overflow-hidden rounded-[8px] border border-line bg-line sm:grid-cols-2" data-testid="storage-budget-by-label">
                  {storageBudget.data.byLabel.map((entry) => (
                    <li key={entry.label} className="flex items-center justify-between gap-3 bg-ground px-3 py-2" data-testid={`storage-budget-label-${entry.label}`}>
                      <span className="min-w-0 break-words text-[13px] text-ink">
                        {entry.labelText}
                        <span className="ml-2 font-mono text-[11px] text-glow">
                          {entry.tracks} {entry.tracks === 1 ? 'track' : 'tracks'}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-[12px] text-ink">{formatGb(entry.gb)}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div>
                <h3 className="text-[14px] font-semibold text-ink">Projected sizes</h3>
                <dl className="mt-2 grid gap-2 text-[12px] leading-relaxed sm:grid-cols-[220px_minmax(0,1fr)] sm:gap-x-4" data-testid="storage-budget-projections">
                  <dt className="font-mono text-glow">FLAC, 1000 tracks at about 4 minutes</dt>
                  <dd className="break-words text-ink" data-testid="storage-projection-flac1000">
                    {formatGbRange(storageBudget.data.projections.flac1000.gbMin, storageBudget.data.projections.flac1000.gbMax)} (estimate 20 to 28 GB).{' '}
                    {storageBudget.data.projections.flac1000.note}
                  </dd>
                  <dt className="font-mono text-glow">MP3 320, 1000 tracks at about 4 minutes</dt>
                  <dd className="break-words text-ink" data-testid="storage-projection-mp3-320">
                    {formatGb(storageBudget.data.projections.mp3_320_1000.gb)} (about 9.6 GB). {storageBudget.data.projections.mp3_320_1000.note}
                  </dd>
                  <dt className="font-mono text-glow">Current upgrade queue</dt>
                  <dd className="break-words text-ink" data-testid="storage-projection-queue">
                    {storageBudget.data.projections.queue.candidates} {storageBudget.data.projections.queue.candidates === 1 ? 'candidate' : 'candidates'} / current{' '}
                    {formatGb(storageBudget.data.projections.queue.currentGb)} / projected FLAC{' '}
                    {formatGbRange(storageBudget.data.projections.queue.flacGbMin, storageBudget.data.projections.queue.flacGbMax)} / increase{' '}
                    {formatGbRange(storageBudget.data.projections.queue.increaseGbMin, storageBudget.data.projections.queue.increaseGbMax)}.
                  </dd>
                </dl>
              </div>

              <form className="border-t border-line pt-4" onSubmit={submitBudget} noValidate data-testid="storage-budget-form">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                  <div className="min-w-0 sm:max-w-[240px] sm:flex-1">
                    <label className="label" htmlFor="storage-budget-input">
                      Warning budget in GB
                    </label>
                    <input
                      id="storage-budget-input"
                      type="number"
                      min={0}
                      max={100000}
                      step={0.01}
                      className="field font-mono text-[13px]"
                      value={budgetInput}
                      onChange={(event) => {
                        setBudgetInput(event.target.value);
                        setBudgetError(null);
                      }}
                      disabled={budgetMutation.isPending}
                      data-testid="storage-budget-input"
                    />
                  </div>
                  <button type="submit" className="btn btn-secondary shrink-0" disabled={budgetMutation.isPending} data-testid="storage-budget-save">
                    {budgetMutation.isPending ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <HardDrive size={16} aria-hidden="true" />}
                    Save warning budget
                  </button>
                </div>
                <p className="mt-1.5 text-[12px] leading-relaxed text-glow">
                  Set 0 to turn the warning off. The budget only shows a warning; it never stops an import, playback or an upgrade.
                </p>
                {budgetError ? (
                  <div className="mt-2 flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2.5 text-[13px] text-rose" role="alert" data-testid="storage-budget-error-message">
                    <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                    <span>{budgetError}</span>
                  </div>
                ) : null}
                <div
                  className={`mt-3 flex items-start gap-2 rounded-[8px] border px-3 py-2.5 text-[13px] leading-relaxed ${
                    storageBudget.data.budgetExceeded ? 'border-line bg-raised text-rose' : 'border-line bg-ground text-glow'
                  }`}
                  role={storageBudget.data.budgetExceeded ? 'alert' : 'status'}
                  data-testid="storage-budget-warning"
                  data-exceeded={storageBudget.data.budgetExceeded ? 'true' : 'false'}
                >
                  <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{storageBudget.data.budgetWarning}</span>
                </div>
              </form>
            </div>
          )}
        </section>

        {/* Importing */}
        <section className="panel px-5 py-5 sm:px-6" aria-labelledby="importing-heading">
          <div className="flex items-center gap-2 text-glow">
            <SlidersHorizontal size={18} aria-hidden="true" />
            <h2 className="section-title" id="importing-heading">
              Importing
            </h2>
          </div>

          <div className="mt-4 flex items-start justify-between gap-4">
            <div className="min-w-0">
              <label htmlFor="convert-toggle" className="text-[14px] font-semibold text-ink">
                Convert non-MP3 files to MP3
              </label>
              <p className="mt-1 text-[14px] leading-relaxed text-glow">
                Off by default: MP3, FLAC, WAV, and other files are copied into your library in their original format. Turn this on to make MP3 copies
                (320 kbps) of non-MP3 files. Your original files are never changed.
              </p>
            </div>
            <RadixSwitch.Root
              id="convert-toggle"
              className="switch-root mt-0.5"
              checked={settings.convertToMp3}
              onCheckedChange={(checked) => convertMutation.mutate(checked)}
              disabled={convertMutation.isPending}
              data-testid="convert-toggle"
            >
              <RadixSwitch.Thumb className="switch-thumb" />
            </RadixSwitch.Root>
          </div>
          {settings.convertToMp3 ? (
            <div
              className="mt-3 flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2.5 text-[14px] text-rose"
              role="alert"
              data-testid="convert-warning"
            >
              <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>Lossless files such as FLAC and WAV are downgraded to lossy MP3 copies while this is on. Turn it off to keep original formats.</span>
            </div>
          ) : null}

          <div className="mt-5 h-px bg-line" />

          <div className="mt-4">
            <h3 className="text-[14px] font-semibold text-ink">Metadata review</h3>
            <p className="mt-1 text-[14px] leading-relaxed text-glow">
              Embedded tags are scored out of 100. When a track scores below 90, Galaxy asks MusicBrainz for a match. A match scoring above{' '}
              {settings.autoFixThreshold} is applied automatically; anything weaker is left flagged as Needs review for you to confirm.
            </p>
          </div>

          <div className="mt-5 h-px bg-line" />

          <div className="mt-4" data-testid="inbox-settings">
            <div className="flex items-center gap-2 text-glow">
              <Inbox size={16} aria-hidden="true" />
              <h3 className="text-[14px] font-semibold text-ink">Inbox</h3>
            </div>
            <p className="mt-1 text-[14px] leading-relaxed text-glow">
              Choose a folder to watch. Audio dropped there is copied into your library with clean names; your originals are never moved or deleted.
            </p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="min-w-0 flex-1">
                <label className="label" htmlFor="inbox-dir">
                  Inbox folder
                </label>
                <input
                  id="inbox-dir"
                  className="field font-mono text-[12px]"
                  value={inboxPath}
                  onChange={(event) => {
                    setInboxPath(event.target.value);
                    setInboxError(null);
                  }}
                  spellCheck={false}
                  autoComplete="off"
                  data-testid="inbox-dir-input"
                />
              </div>
              <button
                type="button"
                className="btn btn-secondary shrink-0"
                onClick={() => inboxDirMutation.mutate(inboxPath.trim())}
                disabled={inboxDirMutation.isPending || !inboxPath.trim() || inboxPath.trim() === settings.inboxDir}
                data-testid="inbox-save-folder"
              >
                {inboxDirMutation.isPending ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <FolderInput size={16} aria-hidden="true" />}
                Save folder
              </button>
            </div>
            <div className="mt-4 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <label htmlFor="inbox-watcher-toggle" className="text-[14px] font-semibold text-ink">
                  Watch the inbox folder
                </label>
                <p className="mt-1 text-[14px] leading-relaxed text-glow">
                  When on, new files are copied after a short pause so half-written downloads are skipped. Off by default; Scan inbox now works either way.
                </p>
              </div>
              <RadixSwitch.Root
                id="inbox-watcher-toggle"
                className="switch-root mt-0.5"
                checked={settings.inboxWatcher}
                onCheckedChange={(checked) => inboxWatcherMutation.mutate(checked)}
                disabled={inboxWatcherMutation.isPending}
                data-testid="inbox-watcher-toggle"
              >
                <RadixSwitch.Thumb className="switch-thumb" />
              </RadixSwitch.Root>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => inboxScanMutation.mutate()}
                disabled={inboxScanMutation.isPending}
                data-testid="inbox-scan-now"
              >
                {inboxScanMutation.isPending ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}
                {inboxScanMutation.isPending ? 'Scanning…' : 'Scan inbox now'}
              </button>
              {inboxReport ? (
                <span className="font-mono text-[12px] text-glow" data-testid="inbox-scan-summary">
                  {inboxReport.total} scanned / {inboxReport.copied} copied / {inboxReport.duplicates} duplicates / {inboxReport.needsReview} need review /{' '}
                  {inboxReport.failed} failed / {inboxReport.skipped} skipped
                </span>
              ) : null}
            </div>
            {inboxError ? (
              <div className="mt-3 flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2.5 text-[14px] text-rose" role="alert">
                <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>{inboxError}</span>
              </div>
            ) : null}
          </div>
        </section>

        {/* Enrichment readiness (schema v6 empty state) */}
        <section className="panel px-5 py-5 sm:px-6" aria-labelledby="enrichment-heading" data-testid="enrichment-settings">
          <div className="flex items-center gap-2 text-glow">
            <Database size={18} aria-hidden="true" />
            <h2 className="section-title" id="enrichment-heading">
              Enrichment
            </h2>
          </div>
          <p className="mt-1.5 text-[14px] leading-relaxed text-glow">
            Enrichment runs deterministic rules and official structured sources in a resumable batch. Every field it fills carries a provenance row. Unknown values stay unknown.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => runEnrichment.mutate()} disabled={runEnrichment.isPending} data-testid="enrichment-run">
              {runEnrichment.isPending ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}
              {runEnrichment.isPending ? 'Enriching library…' : 'Enrich library'}
            </button>
            {enrichment.data ? (
              <span className="font-mono text-[12px] text-glow" data-testid="enrichment-status">
                {Object.entries(enrichment.data.statusCounts).map(([status, count]) => `${count} ${status}`).join(' / ') || '0 tracks'}
                {` / ${enrichment.data.pendingReviews} pending review`}
                {enrichment.data.officialOffline || enrichment.data.offline ? ' / offline: deterministic rules only' : ''}
              </span>
            ) : null}
          </div>
          {enrichment.data?.livePass ? (
            <div className="mt-3 rounded-[8px] border border-line bg-ground px-3 py-2 text-[12px] leading-relaxed" data-testid="enrichment-live-pass">
              <span className="font-mono text-glow">{enrichment.data.livePass.kind === 'real_titles' ? 'Real-title live pass' : 'Live-source pass'}</span>{' '}
              <span className="text-ink">
                {enrichment.data.livePass.date || 'undated'} / {enrichment.data.livePass.trackCount ?? 0} tracks / {enrichment.data.livePass.endpoints.join(', ') || 'no endpoints recorded'} / outcome: {enrichment.data.livePass.outcome || 'unknown'}
                {enrichment.data.livePass.kind === 'real_titles' ? ` / live matches that wrote provenance: ${enrichment.data.livePass.liveMatches ?? 0}` : ''}
              </span>
              {enrichment.data.livePass.errors.length > 0 ? (
                <div className="mt-1 font-mono text-[11px] text-glow" data-testid="enrichment-live-pass-errors">
                  Degraded: {enrichment.data.livePass.errors.join(' ; ')}
                </div>
              ) : null}
            </div>
          ) : (
            <p className="mt-3 text-[12px] leading-relaxed text-glow" data-testid="enrichment-live-pass-empty">
              No live-source pass recorded yet. The app works offline with deterministic rules only.
            </p>
          )}
          {enrichment.data && enrichment.data.recentJobs.length > 0 ? (
            <ul className="mt-3 flex flex-col gap-1 font-mono text-[12px] text-glow" data-testid="enrichment-jobs">
              {enrichment.data.recentJobs.slice(0, 5).map((job) => (
                <li key={job.id}>
                  #{job.id} {job.kind} / {job.status} / track {job.trackId ?? 'batch'} / lane {job.lane || 'deterministic'}
                  {job.error ? ` / ${job.error}` : ''}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 font-mono text-[12px] leading-relaxed text-ink" data-testid="enrichment-empty">
              No enrichment jobs yet. Nothing has been filled automatically.
            </p>
          )}
          {doctor.data ? (
            <dl className="mt-4 grid gap-2 text-[12px] sm:grid-cols-[140px_minmax(0,1fr)] sm:gap-x-4">
              <dt className="font-mono text-glow">Fingerprint tool</dt>
              <dd className="break-all font-mono text-ink" data-testid="enrichment-fpcalc">
                {doctor.data.fpcalc?.found ? `Ready (${doctor.data.fpcalc.version || doctor.data.fpcalc.path})` : 'Missing fpcalc. Fingerprinting is off; rules still run.'}
              </dd>
              <dt className="font-mono text-glow">Local model</dt>
              <dd className="break-all font-mono text-ink" data-testid="enrichment-model">
                {doctor.data.research?.found && doctor.data.research.modelFound
                  ? `Ready (${doctor.data.research.model} at ${doctor.data.research.endpoint})`
                  : 'No local model ready. Research is off; deterministic rules and official sources still run.'}
              </dd>
              <dt className="font-mono text-glow">AcoustID key</dt>
              <dd className="font-mono text-ink" data-testid="enrichment-acoustid">
                {doctor.data.acoustid?.configured ? 'Configured' : 'Not set. Optional.'}
              </dd>
              <dt className="font-mono text-glow">Mini-player</dt>
              <dd className="font-mono text-ink" data-testid="mini-player-status">
                Route preview available at /mini-player. Native always-on-top shell, tray and global shortcuts are unproven until the Windows compile.
              </dd>
            </dl>
          ) : null}
        </section>

        {/* Open-model research (Slice 4) */}
        <section className="panel px-5 py-5 sm:px-6" aria-labelledby="research-heading" data-testid="research-settings">
          <div className="flex items-center gap-2 text-glow">
            <ShieldCheck size={18} aria-hidden="true" />
            <h2 className="section-title" id="research-heading">
              Research
            </h2>
          </div>
          <p className="mt-2 text-[14px] leading-relaxed text-glow">
            Open-model research fills missing fields only. Every proposed field needs a fetched citation that the validator checked. Model fields never auto-apply; they queue in the review queue with their citations.
          </p>

          <form className="mt-4 flex flex-col gap-4" onSubmit={submitResearch} data-testid="research-form">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="min-w-0">
                <label htmlFor="research-lane" className="label">
                  Model lane
                </label>
                <select
                  id="research-lane"
                  className="field w-full min-w-0 font-mono text-[13px]"
                  value={researchLane}
                  onChange={(event) => setResearchLane(event.target.value as 'local' | 'cloud' | 'none')}
                  data-testid="research-lane-select"
                >
                  <option value="local">Local model (Ollama or llama.cpp)</option>
                  <option value="cloud">OpenRouter cloud (optional)</option>
                  <option value="none">No model (deterministic only)</option>
                </select>
                <p className="mt-1.5 text-[12px] leading-relaxed text-glow">
                  Local is the default. Cloud is off by default. No model keeps deterministic rules and official sources and labels research unavailable.
                </p>
              </div>
              <div className="min-w-0 rounded-[8px] border border-line bg-ground px-3 py-2.5 text-[12px] leading-relaxed text-glow">
                <div className="label !mb-0">Privacy</div>
                <p className="mt-1" data-testid="research-privacy-label">
                  {researchLane === 'cloud'
                    ? 'Cloud sends only title, artist, aliases, public IDs and missing field names. It never sends file paths, play history, notes, lyrics, audio or tokens.'
                    : researchLane === 'local'
                      ? 'Local lane has no model egress. Requests go only to a loopback endpoint on this PC. Fetched public sources are cached with URL, title, date, excerpt and hash.'
                      : 'No model lane selected. No track data leaves this PC for research.'}
                </p>
              </div>
            </div>

            {researchLane === 'local' ? (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="min-w-0">
                  <label htmlFor="research-endpoint" className="label">
                    Local endpoint
                  </label>
                  <input
                    id="research-endpoint"
                    className="field w-full min-w-0 font-mono text-[13px]"
                    value={researchEndpoint}
                    onChange={(event) => setResearchEndpoint(event.target.value)}
                    placeholder="http://127.0.0.1:11434"
                    spellCheck={false}
                    data-testid="research-endpoint-input"
                  />
                  <p className="mt-1.5 text-[12px] leading-relaxed text-glow">Ollama or a llama.cpp OpenAI-compatible endpoint on this PC. Remote endpoints are refused in the local lane.</p>
                </div>
                <div className="min-w-0">
                  <label htmlFor="research-model" className="label">
                    Local model
                  </label>
                  <input
                    id="research-model"
                    className="field w-full min-w-0 font-mono text-[13px]"
                    value={researchModel}
                    onChange={(event) => setResearchModel(event.target.value)}
                    placeholder="qwen2.5:7b-instruct"
                    spellCheck={false}
                    data-testid="research-model-input"
                  />
                  <p className="mt-1.5 text-[12px] leading-relaxed text-glow">Qwen-class 7 to 14B instruct preferred. The model name is recorded on every research job.</p>
                </div>
              </div>
            ) : null}

            {researchLane === 'cloud' ? (
              <div className="flex flex-col gap-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="min-w-0">
                    <label htmlFor="research-cloud-model" className="label">
                      OpenRouter model
                    </label>
                    <input
                      id="research-cloud-model"
                      className="field w-full min-w-0 font-mono text-[13px]"
                      value={researchCloudModel}
                      onChange={(event) => setResearchCloudModel(event.target.value)}
                      placeholder="qwen/qwen3-8b"
                      spellCheck={false}
                      data-testid="research-cloud-model-input"
                    />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="research-cloud-key" className="label">
                      OpenRouter key {settings.researchCloudKeySet ? '(saved, hidden)' : '(not set)'}
                    </label>
                    <input
                      id="research-cloud-key"
                      type="password"
                      className="field w-full min-w-0 font-mono text-[13px]"
                      value={researchCloudKey}
                      onChange={(event) => setResearchCloudKey(event.target.value)}
                      placeholder={settings.researchCloudKeySet ? 'Saved key is hidden. Leave blank to keep.' : 'Paste OpenRouter key'}
                      autoComplete="off"
                      spellCheck={false}
                      data-testid="research-cloud-key-input"
                    />
                    <p className="mt-1.5 text-[12px] leading-relaxed text-glow">The key is stored locally and never returned by settings, jobs or logs.</p>
                  </div>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="min-w-0">
                    <label htmlFor="research-track-cap" className="label">
                      Per-track cost cap (cents)
                    </label>
                    <input
                      id="research-track-cap"
                      type="number"
                      min={0}
                      max={10000}
                      step={0.01}
                      className="field w-full min-w-0 font-mono text-[13px]"
                      value={researchTrackCap}
                      onChange={(event) => setResearchTrackCap(event.target.value)}
                      data-testid="research-track-cap-input"
                    />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="research-batch-cap" className="label">
                      Batch cost cap (cents)
                    </label>
                    <input
                      id="research-batch-cap"
                      type="number"
                      min={0}
                      max={10000}
                      step={0.01}
                      className="field w-full min-w-0 font-mono text-[13px]"
                      value={researchBatchCap}
                      onChange={(event) => setResearchBatchCap(event.target.value)}
                      data-testid="research-batch-cap-input"
                    />
                  </div>
                </div>
                <p className="text-[12px] leading-relaxed text-glow">
                  The estimate is shown before a cloud run. Actual cost goes into the research job log. A cap of 0 blocks cloud requests. A batch stops at its cap and returns a partial report.
                </p>
              </div>
            ) : null}

            {researchLane === 'none' ? (
              <p className="rounded-[8px] border border-line bg-ground px-3 py-2.5 text-[12px] leading-relaxed text-glow">
                No model lane is selected. Deterministic rules and official sources still run. Research fields stay unknown and are labeled unavailable; no fixture is shown as live.
              </p>
            ) : null}

            {researchError ? (
              <div className="flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2.5 text-[13px] text-rose" role="alert" data-testid="research-error-message">
                <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>{researchError}</span>
              </div>
            ) : null}

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <button type="submit" className="btn btn-secondary shrink-0" disabled={researchMutation.isPending} data-testid="research-save">
                {researchMutation.isPending ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <ShieldCheck size={16} aria-hidden="true" />}
                Save research settings
              </button>
              <span className="text-[12px] leading-relaxed text-glow">Saving re-checks the doctor status. No model response is stored as live unless a real model call runs.</span>
            </div>
          </form>

          <div
            className={`mt-4 flex items-start gap-2 rounded-[8px] border px-3 py-2.5 text-[13px] leading-relaxed ${
              researchReady ? 'border-line bg-ground text-ink' : 'border-line bg-raised text-rose'
            }`}
            role="status"
            data-testid="research-lane-status"
            data-degraded={researchReady ? 'false' : 'true'}
            data-lane={research?.lane || settings.researchLane}
          >
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <div>{researchStatusText}</div>
              {!researchReady && research?.hint ? (
                <div className="mt-1 break-words font-mono text-[11px] text-glow" data-testid="research-degraded-hint">
                  {research.hint}
                </div>
              ) : null}
            </div>
          </div>
        </section>

        {/* AI and MCP */}
        <McpPanel />

        {/* Backup */}
        <section className="panel px-5 py-5 sm:px-6" aria-labelledby="backup-heading">
          <div className="flex items-center gap-2 text-glow">
            <Download size={18} aria-hidden="true" />
            <h2 className="section-title" id="backup-heading">
              Backup
            </h2>
          </div>
          <div className="mt-2 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <p className="max-w-2xl text-[14px] leading-relaxed text-glow">
              Export a JSON catalog with your tracks, albums, playlists, settings, and listening stats. Audio files and cover images are not included;
              copy your library and data folders to back those up.
            </p>
            <button type="button" className="btn btn-primary shrink-0" onClick={() => void exportBackup()} disabled={exporting} data-testid="export-backup">
              {exporting ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}
              {exporting ? 'Preparing…' : 'Export backup'}
            </button>
          </div>
        </section>

        {/* Health */}
        <section className="panel px-5 py-5 sm:px-6" aria-labelledby="health-heading" data-testid="doctor-section">
          <div className="flex items-center gap-2 text-glow">
            <Activity size={18} aria-hidden="true" />
            <h2 className="section-title" id="health-heading">
              Health
            </h2>
          </div>
          {doctor.isPending ? (
            <p className="mt-2 text-[14px] text-glow">Checking the local install…</p>
          ) : doctor.isError || !doctor.data ? (
            <p className="mt-2 text-[14px] text-glow">The health check could not be read.</p>
          ) : (
            <dl className="mt-3 grid gap-2 text-[12px] sm:grid-cols-[140px_minmax(0,1fr)] sm:gap-x-4">
              <dt className="font-mono text-glow">Node runtime</dt>
              <dd className="font-mono text-ink" data-testid="doctor-node">
                {doctor.data.node}
              </dd>
              <dt className="font-mono text-glow">Catalog journal</dt>
              <dd className="font-mono text-ink" data-testid="doctor-wal">
                {doctor.data.database.journalMode || 'unknown'}
                {doctor.data.database.journalMode === 'wal' ? ' (safe concurrent writes)' : ' (WAL not active)'}
              </dd>
              {(['ffmpeg', 'ffprobe', 'ytDlp'] as const).map((key) => {
                const tool = doctor.data.tools[key];
                return (
                  <div key={key} className="contents">
                    <dt className="font-mono text-glow">{key === 'ytDlp' ? 'yt-dlp' : key}</dt>
                    <dd className="break-all font-mono text-ink" data-testid={`doctor-${key}`}>
                      {tool.found ? tool.version || tool.path : 'Not found'}
                    </dd>
                  </div>
                );
              })}
              {doctor.data.fpcalc ? (
                <div className="contents">
                  <dt className="font-mono text-glow">fpcalc</dt>
                  <dd className="break-all font-mono text-ink" data-testid="doctor-fpcalc">
                    {doctor.data.fpcalc.found ? doctor.data.fpcalc.version || doctor.data.fpcalc.path : `Not found. ${doctor.data.fpcalc.hint}`}
                  </dd>
                </div>
              ) : null}
              {doctor.data.research ? (
                <div className="contents">
                  <dt className="font-mono text-glow">Model lane</dt>
                  <dd className="break-all font-mono text-ink" data-testid="doctor-model">
                    {doctor.data.research.found
                      ? `${doctor.data.research.model || 'No model chosen'}${doctor.data.research.modelFound ? ' ready' : ' not listed'} at ${doctor.data.research.endpoint}`
                      : `Not available at ${doctor.data.research.endpoint}. ${doctor.data.research.error || ''} ${doctor.data.research.hint || ''}`.trim()}
                  </dd>
                </div>
              ) : null}
              {doctor.data.acoustid ? (
                <div className="contents">
                  <dt className="font-mono text-glow">AcoustID</dt>
                  <dd className="break-all font-mono text-ink" data-testid="doctor-acoustid">
                    {doctor.data.acoustid.configured ? `Key configured (${doctor.data.acoustid.source})` : `Key not set. ${doctor.data.acoustid.hint}`}
                  </dd>
                </div>
              ) : null}
              <dt className="font-mono text-glow">Inbox folder</dt>
              <dd className="break-all font-mono text-ink">{doctor.data.folders.inbox.path}</dd>
              <dt className="font-mono text-glow">Offline mode</dt>
              <dd className="font-mono text-ink">{doctor.data.offline ? 'On: metadata lookups disabled' : 'Off'}</dd>
              <dt className="font-mono text-glow">MCP</dt>
              <dd className="break-all font-mono text-ink">
                {doctor.data.mcp.stdio} · HTTP {doctor.data.mcp.http}
              </dd>
              {doctor.data.modes?.length ? (
                <>
                  <dt className="font-mono text-glow">Modes</dt>
                  <dd className="flex flex-col gap-1 font-mono text-[12px] leading-relaxed text-ink" data-testid="doctor-modes">
                    {doctor.data.modes.map((mode) => (
                      <span key={mode}>{mode}</span>
                    ))}
                  </dd>
                </>
              ) : null}
            </dl>
          )}
        </section>

        {/* Privacy */}
        <section className="panel px-5 py-5 sm:px-6" aria-labelledby="privacy-heading">
          <div className="flex items-center gap-2 text-glow">
            <ShieldCheck size={18} aria-hidden="true" />
            <h2 className="section-title" id="privacy-heading">
              Privacy
            </h2>
          </div>
          <ul className="mt-3 flex flex-col gap-2 text-[14px] leading-relaxed text-glow">
            <li>Private by design: no account, no cloud sync, no sharing, and no social features. Your library and listening stats stay on this PC.</li>
            <li>The local service only accepts connections from this PC (127.0.0.1) and rejects requests that come from other pages.</li>
            <li>
              MusicBrainz is contacted only when you look up metadata, or when an import has incomplete tags that need auto-fixing. Start the app
              with <code className="font-mono text-[12px] text-ink">GALAXY_OFFLINE=1</code> to turn that lookup off.
            </li>
            <li>YouTube imports run only after you confirm you own the recording or have permission to download it. Link imports accept one video link or a playlist link. Playlist entries with unknown or blocked rights never download.</li>
          </ul>
          <div className="mt-4 flex items-center gap-2 font-mono text-[12px] text-glow">
            <RefreshCw size={13} aria-hidden="true" />
            Galaxy Music Library {settings.version}
          </div>
        </section>
      </div>

      <AppDialog
        open={moveOpen}
        onOpenChange={(open) => {
          if (!moving) setMoveOpen(open);
        }}
        title="Change library folder"
        description="Choose a new home for your managed audio files. Existing tracks and their tags move with you."
        testId="move-folder-dialog"
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setMoveOpen(false)} disabled={moving}>
              Cancel
            </button>
            <button type="submit" form="move-folder-form" className="btn btn-primary" disabled={moving} data-testid="confirm-move-folder">
              {moving ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <FolderInput size={16} aria-hidden="true" />}
              {moving ? 'Moving files…' : 'Move library here'}
            </button>
          </>
        }
      >
        <form id="move-folder-form" onSubmit={submitMove} className="flex flex-col gap-4" noValidate>
          <div>
            <label className="label" htmlFor="new-library-path">
              Full folder path
            </label>
            <input
              id="new-library-path"
              className="field font-mono text-[12px]"
              value={nextPath}
              onChange={(event) => setNextPath(event.target.value)}
              placeholder="D:\Music\Galaxy Library"
              spellCheck={false}
              autoComplete="off"
              disabled={moving}
              data-testid="new-library-path"
            />
          </div>
          <ul className="flex flex-col gap-1.5 text-[12px] leading-relaxed text-glow">
            <li>The folder is created if it does not exist. Choose a folder outside the current library folder.</li>
            <li>Every managed track moves into the new folder with its artist and album structure. If a file cannot be moved, the library stays where it is.</li>
            <li>Playlists, stats, and covers stay in the app data folder and keep working.</li>
          </ul>
          {moveError ? (
            <div className="flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2.5 text-[14px] text-rose" role="alert" data-testid="move-folder-error">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>{moveError}</span>
            </div>
          ) : null}
        </form>
      </AppDialog>
    </PageTransition>
  );
}
