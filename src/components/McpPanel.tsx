import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as RadixSwitch from '@radix-ui/react-switch';
import { AlertTriangle, Copy, Download, Eye, EyeOff, FileText, LoaderCircle, Plug, RefreshCw } from 'lucide-react';
import { clsx } from 'clsx';
import { api, ApiError } from '../lib/api';
import { SETTINGS_KEY } from '../lib/queries';
import { useUiStore } from '../lib/uiStore';
import type { McpStatus, VaultReport } from '../lib/types';

const MCP_KEY = ['mcp-status'] as const;

const CLIENTS: Array<{ key: 'claude' | 'cursor' | 'codex' | 'chatgpt'; label: string; merge: boolean }> = [
  { key: 'claude', label: 'Claude Desktop', merge: true },
  { key: 'cursor', label: 'Cursor', merge: true },
  { key: 'codex', label: 'Codex', merge: false },
  { key: 'chatgpt', label: 'ChatGPT', merge: false },
];

function apiMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return [error.message, error.recovery].filter(Boolean).join(' ');
  return fallback;
}

function shortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

function summarizeVault(report: VaultReport): string {
  if (report.written !== undefined) {
    return `Vault generated: ${report.tracks ?? 0} notes, ${report.written} written, ${report.unchanged} unchanged, ${report.backedUp ?? 0} backups, ${report.orphanCount} orphans.`;
  }
  return `Sync: ${report.scanned ?? 0} scanned, ${report.applied ?? 0} applied, ${report.unchanged} unchanged, ${report.rejected ?? 0} rejected, ${report.orphanCount} orphans.`;
}

export function McpPanel() {
  const queryClient = useQueryClient();
  const showToast = useUiStore((state) => state.showToast);
  const status = useQuery<McpStatus>({ queryKey: MCP_KEY, queryFn: api.mcpStatus, staleTime: 10_000, retry: false });
  const [client, setClient] = useState<'claude' | 'cursor' | 'codex' | 'chatgpt'>('claude');
  const [vaultReport, setVaultReport] = useState<VaultReport | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [tokenVisible, setTokenVisible] = useState(false);
  const hideTimer = useRef<number | null>(null);

  const clearHideTimer = () => {
    if (hideTimer.current !== null) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  };

  const hideToken = () => {
    clearHideTimer();
    setTokenVisible(false);
  };

  const revealToken = () => {
    clearHideTimer();
    setTokenVisible(true);
    hideTimer.current = window.setTimeout(() => {
      hideTimer.current = null;
      setTokenVisible(false);
    }, 15000);
  };

  useEffect(() => clearHideTimer, []);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: MCP_KEY });
    void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
  };

  const toggleMutation = useMutation({
    mutationFn: (patch: { mcpWriteEnabled?: boolean; mcpPlaybackEnabled?: boolean; vaultWatcher?: boolean }) => api.updateSettings(patch),
    onSuccess: () => refresh(),
    onError: (error: unknown) => setActionError(apiMessage(error, 'That MCP setting could not be saved.')),
  });

  const generateMutation = useMutation({
    mutationFn: api.vaultGenerate,
    onSuccess: (report) => {
      setVaultReport(report);
      setActionError(null);
      refresh();
      showToast(`Vault generated: ${report.written} written, ${report.unchanged} unchanged.`, 'success');
    },
    onError: (error: unknown) => setActionError(apiMessage(error, 'The vault could not be generated.')),
  });

  const syncMutation = useMutation({
    mutationFn: api.vaultSync,
    onSuccess: (report) => {
      setVaultReport(report);
      setActionError(null);
      refresh();
      const applied = report.applied ?? 0;
      const rejected = report.rejected ?? 0;
      showToast(
        applied > 0
          ? `Vault sync applied ${applied} ${applied === 1 ? 'edit' : 'edits'}; ${rejected} rejected.`
          : rejected > 0
            ? `Vault sync rejected ${rejected} ${rejected === 1 ? 'note' : 'notes'}.`
            : 'Vault sync found no edits.',
        rejected > 0 ? 'error' : 'success',
      );
    },
    onError: (error: unknown) => setActionError(apiMessage(error, 'The vault could not be synced.')),
  });

  const tokenMutation = useMutation({
    mutationFn: api.regenerateMcpToken,
    onSuccess: () => {
      hideToken();
      refresh();
      showToast('New MCP token created. Old tokens no longer work.', 'success');
    },
    onError: (error: unknown) => setActionError(apiMessage(error, 'The token could not be regenerated.')),
  });

  const mergeMutation = useMutation({
    mutationFn: (target: 'claude' | 'cursor') => api.mergeMcpConfig(target),
    onSuccess: (result) => {
      showToast(result.created ? `Config created: ${result.path}` : `Config updated with a backup: ${result.backupPath}`, 'success');
    },
    onError: (error: unknown) => setActionError(apiMessage(error, 'The client config could not be updated. Copy the snippet instead.')),
  });

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`${label} copied.`, 'success');
    } catch {
      showToast('The clipboard could not be reached. Select the text and copy it yourself.', 'error');
    }
  };

  const exportAudit = () => {
    if (!status.data) return;
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), audit: status.data.audit }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'galaxy-mcp-audit.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  const busy = generateMutation.isPending || syncMutation.isPending;

  return (
    <section className="panel px-5 py-5 sm:px-6" aria-labelledby="mcp-heading" data-testid="mcp-settings">
      <div className="flex items-center gap-2 text-glow">
        <Plug size={18} aria-hidden="true" />
        <h2 className="section-title" id="mcp-heading">
          AI and MCP
        </h2>
      </div>
      <p className="mt-1.5 text-[14px] leading-relaxed text-glow">
        Connect an AI assistant to your library on this PC, and keep a markdown copy of every track in the vault folder. Read-only is the default.
      </p>

      {status.isPending ? (
        <p className="mt-3 text-[14px] text-glow">Reading MCP status…</p>
      ) : status.isError || !status.data ? (
        <p className="mt-3 text-[14px] text-rose" role="alert">
          The MCP status could not be read. Make sure the app is still running, then try again.
        </p>
      ) : (
        <div className="mt-4 flex flex-col gap-5">
          <dl className="grid gap-2 text-[12px] sm:grid-cols-[140px_minmax(0,1fr)] sm:gap-x-4">
            <dt className="font-mono text-glow">MCP command</dt>
            <dd className="break-all font-mono text-ink" data-testid="mcp-binary">
              {status.data.nodePath} {status.data.binaryPath}
            </dd>
            <dt className="font-mono text-glow">HTTP loopback</dt>
            <dd className="break-all font-mono text-ink" data-testid="mcp-http-status">
              {status.data.http.running
                ? `Listening on ${status.data.http.url} (127.0.0.1 only, bearer token required)`
                : `Off${status.data.http.error ? `: ${status.data.http.error}` : ''}`}
            </dd>
            <dt className="font-mono text-glow">Vault folder</dt>
            <dd className="break-all font-mono text-ink" data-testid="mcp-vault-dir">
              {status.data.vaultDir}
            </dd>
            <dt className="font-mono text-glow">Vault notes</dt>
            <dd className="font-mono text-ink" data-testid="vault-summary">
              {status.data.vault.notes} notes for {status.data.vault.tracks} tracks · {status.data.vault.orphans} orphans
            </dd>
            <dt className="font-mono text-glow">Token</dt>
            <dd>
              <div
                className="rounded-[8px] border border-line bg-ground px-3 py-2 font-mono text-[12px] leading-relaxed break-all text-ink"
                data-testid="mcp-token"
                data-token-visible={tokenVisible ? 'true' : 'false'}
                aria-label={tokenVisible ? 'MCP token visible' : 'MCP token hidden'}
              >
                {tokenVisible ? status.data.token : '••••••••••••••••••••••••••••••••'}
              </div>
              <p className="mt-1.5 text-[12px] leading-relaxed text-glow">
                Hidden by default. Reveal shows the token for 15 seconds, then hides it again. Copy works without revealing.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => (tokenVisible ? hideToken() : revealToken())}
                  data-testid="mcp-reveal-token"
                >
                  {tokenVisible ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                  {tokenVisible ? 'Hide token' : 'Reveal token'}
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copyText(status.data.token, 'Token')} data-testid="mcp-copy-token">
                  <Copy size={14} aria-hidden="true" />
                  Copy token
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => tokenMutation.mutate()}
                  disabled={tokenMutation.isPending}
                  data-testid="mcp-regenerate-token"
                >
                  {tokenMutation.isPending ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
                  Regenerate token
                </button>
              </div>
              <p className="mt-1.5 text-[12px] leading-relaxed text-glow">
                Regenerate makes a new token and stops the old token at once.
              </p>
              <p className="mt-2 flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2 text-[12px] leading-relaxed text-ink" data-testid="mcp-token-reminder">
                <AlertTriangle size={14} className="mt-0.5 shrink-0 text-glow" aria-hidden="true" />
                <span>Rotate the token before you share a screenshot of this page. Keep the token hidden and out of screenshots, logs and tickets.</span>
              </p>
            </dd>
          </dl>

          <div className="h-px bg-line" />

          {/* Permissions */}
          <div className="flex flex-col gap-4">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <label htmlFor="mcp-write-toggle" className="text-[14px] font-semibold text-ink">
                  Allow write tools
                </label>
                <p className="mt-1 text-[14px] leading-relaxed text-glow">
                  Metadata edits, batch edits, playlist changes, vault note writes, and real inbox scans. Every write takes a backup first.
                </p>
              </div>
              <RadixSwitch.Root
                id="mcp-write-toggle"
                className="switch-root mt-0.5"
                checked={status.data.writeEnabled}
                onCheckedChange={(checked) => toggleMutation.mutate({ mcpWriteEnabled: checked })}
                disabled={toggleMutation.isPending}
                data-testid="mcp-write-toggle"
              >
                <RadixSwitch.Thumb className="switch-thumb" />
              </RadixSwitch.Root>
            </div>
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <label htmlFor="mcp-playback-toggle" className="text-[14px] font-semibold text-ink">
                  Allow playback control
                </label>
                <p className="mt-1 text-[14px] leading-relaxed text-glow">
                  Play, pause, queue, seek, volume, and equalizer presets in the open Galaxy window. Each command is logged.
                </p>
              </div>
              <RadixSwitch.Root
                id="mcp-playback-toggle"
                className="switch-root mt-0.5"
                checked={status.data.playbackEnabled}
                onCheckedChange={(checked) => toggleMutation.mutate({ mcpPlaybackEnabled: checked })}
                disabled={toggleMutation.isPending}
                data-testid="mcp-playback-toggle"
              >
                <RadixSwitch.Thumb className="switch-thumb" />
              </RadixSwitch.Root>
            </div>
          </div>

          <div className="h-px bg-line" />

          {/* Vault */}
          <div data-testid="vault-controls">
            <div className="flex items-center gap-2 text-glow">
              <FileText size={16} aria-hidden="true" />
              <h3 className="text-[14px] font-semibold text-ink">Markdown vault</h3>
            </div>
            <p className="mt-1 text-[14px] leading-relaxed text-glow">
              Notes mirror the database. Sync accepts changes to AI Notes and ai_tags only; track_id and file_path are read-only and a rejected note is left
              untouched. A hash check stops sync loops.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => generateMutation.mutate()} disabled={busy} data-testid="vault-generate">
                {generateMutation.isPending ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <FileText size={15} aria-hidden="true" />}
                {generateMutation.isPending ? 'Generating…' : 'Generate vault'}
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => syncMutation.mutate()} disabled={busy} data-testid="vault-sync">
                {syncMutation.isPending ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}
                {syncMutation.isPending ? 'Syncing…' : 'Sync edits now'}
              </button>
              <label htmlFor="vault-watcher-toggle" className="ml-1 text-[12px] text-glow">
                Watch folder
              </label>
              <RadixSwitch.Root
                id="vault-watcher-toggle"
                className="switch-root"
                checked={status.data.vaultWatcher}
                onCheckedChange={(checked) => toggleMutation.mutate({ vaultWatcher: checked })}
                disabled={toggleMutation.isPending}
                data-testid="vault-watcher-toggle"
              >
                <RadixSwitch.Thumb className="switch-thumb" />
              </RadixSwitch.Root>
            </div>
            {vaultReport ? (
              <p className="mt-3 font-mono text-[12px] leading-relaxed text-ink" data-testid="vault-report">
                {summarizeVault(vaultReport)}
                {vaultReport.orphans.length > 0 ? ` Orphans: ${vaultReport.orphans.slice(0, 3).join(', ')}${vaultReport.orphans.length > 3 ? '…' : ''}` : ''}
              </p>
            ) : null}
          </div>

          <div className="h-px bg-line" />

          {/* Client snippets */}
          <div data-testid="mcp-clients">
            <h3 className="text-[14px] font-semibold text-ink">Connect an assistant</h3>
            <p className="mt-1 text-[14px] leading-relaxed text-glow">
              Copy a config snippet, or let Galaxy add the entry for Claude Desktop or Cursor. Galaxy backs up an existing config file before it merges the
              entry and never replaces the whole file.
            </p>
            <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="MCP client">
              {CLIENTS.map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  className={clsx('chip', client === entry.key && 'border-bright text-ink')}
                  aria-pressed={client === entry.key}
                  onClick={() => setClient(entry.key)}
                  data-testid={`mcp-client-${entry.key}`}
                >
                  {entry.label}
                </button>
              ))}
            </div>
            <pre
              className="mt-3 max-h-56 overflow-auto rounded-[8px] border border-line bg-ground px-3 py-2.5 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-all text-ink"
              data-testid="mcp-snippet"
            >
              {status.data.snippets[client]}
            </pre>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void copyText(status.data.snippets[client], `${CLIENTS.find((entry) => entry.key === client)?.label} config`)}
                data-testid="mcp-copy-snippet"
              >
                <Copy size={14} aria-hidden="true" />
                Copy config
              </button>
              {client === 'claude' || client === 'cursor' ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => mergeMutation.mutate(client)}
                  disabled={mergeMutation.isPending}
                  data-testid="mcp-merge-config"
                >
                  {mergeMutation.isPending ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : null}
                  Add to {client === 'claude' ? 'Claude Desktop' : 'Cursor'}
                </button>
              ) : null}
            </div>
          </div>

          <div className="h-px bg-line" />

          {/* Audit log */}
          <div data-testid="mcp-audit">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[14px] font-semibold text-ink">Recent MCP activity</h3>
              <button type="button" className="btn btn-ghost btn-sm" onClick={exportAudit} data-testid="mcp-audit-export">
                <Download size={14} aria-hidden="true" />
                Export log
              </button>
            </div>
            {status.data.audit.length === 0 ? (
              <p className="mt-2 text-[12px] text-glow" data-testid="mcp-audit-empty">
                No MCP calls yet. Every tool call and vault sync is logged here with time, transport, permission, and result.
              </p>
            ) : (
              <ul className="mt-2 flex flex-col divide-y divide-line" data-testid="mcp-audit-list">
                {status.data.audit.slice(0, 8).map((entry) => (
                  <li key={entry.id} className="flex flex-col gap-0.5 py-2 font-mono text-[12px] leading-relaxed sm:flex-row sm:items-baseline sm:gap-3">
                    <span className="shrink-0 text-glow">{shortTime(entry.at)}</span>
                    <span className="shrink-0 text-ink">
                      {entry.tool} · {entry.transport} · {entry.permission} ·{' '}
                      <span className={entry.status === 'ok' ? 'text-glow' : 'text-rose'}>{entry.status}</span>
                    </span>
                    <span className="min-w-0 break-words text-soft">{entry.result}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {actionError ? (
            <div className="flex items-start gap-2 rounded-[8px] border border-line bg-raised px-3 py-2.5 text-[14px] text-rose" role="alert" data-testid="mcp-error">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>{actionError}</span>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
