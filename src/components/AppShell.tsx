import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import * as RadixDialog from '@radix-ui/react-dialog';
import {
  BarChart3,
  Disc3,
  FolderPlus,
  LibraryBig,
  ListChecks,
  ListMusic,
  Menu,
  Palette,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  WifiOff,
  X,
} from 'lucide-react';
import { clsx } from 'clsx';
import { api } from '../lib/api';
import { LIBRARY_KEY, useLibrary, useStatsEvents } from '../lib/queries';
import { useOnlineStatus, useStandaloneDisplay } from '../lib/pwa';
import { executePlayerCommand, playerDebugSnapshot, usePlayerStore } from '../lib/playerStore';
import { tauriGlobal } from '../lib/miniPlayer';
import { useUiStore } from '../lib/uiStore';
import { MotionConfig } from 'motion/react';
import { BrandLockup } from './Logo';
import { PlayerBar } from './PlayerBar';
import { MetadataEditorDialog } from './MetadataEditorDialog';
import { QualityEvidenceDialog } from './QualityEvidenceDialog';
import { RemoveTrackDialog } from './RemoveTrackDialog';
import { PlaylistDialog } from './PlaylistDialog';
import { Toaster } from './Toaster';
import { AppDialog } from './Dialog';

interface NavEntry {
  to: string;
  label: string;
  icon: typeof LibraryBig;
  end?: boolean;
}

const NAV_GROUPS: Array<{ label: string; items: NavEntry[] }> = [
  {
    label: 'Collection',
    items: [
      { to: '/', label: 'Library', icon: LibraryBig, end: true },
      { to: '/albums', label: 'Albums', icon: Disc3 },
      { to: '/playlists', label: 'Playlists', icon: ListMusic },
      { to: '/upgrade', label: 'Upgrade', icon: TrendingUp },
    ],
  },
  {
    label: 'Add and find',
    items: [
      { to: '/add', label: 'Add music', icon: FolderPlus },
      { to: '/review', label: 'Review', icon: ListChecks },
      { to: '/search', label: 'Search', icon: Search },
    ],
  },
  {
    label: 'Insights',
    items: [
      { to: '/stats', label: 'Stats', icon: BarChart3 },
      { to: '/taste', label: 'Taste & DJ', icon: Sparkles },
    ],
  },
];

function NavLinks({
  onNavigate,
  designMode,
  onToggleDesign,
}: {
  onNavigate?: () => void;
  designMode: 'current' | 'prototype';
  onToggleDesign: () => void;
}) {
  return (
    <nav aria-label="Primary" className="flex flex-1 flex-col gap-6">
      {NAV_GROUPS.map((group) => (
        <div key={group.label}>
          <div className="eyebrow mb-2 px-3">{group.label}</div>
          <ul className="flex flex-col gap-1">
            {group.items.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  end={item.end}
                  onClick={onNavigate}
                  className={({ isActive }) => clsx('nav-item', isActive && 'is-active')}
                >
                  <item.icon size={18} aria-hidden="true" />
                  {item.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <div className="mt-auto flex flex-col gap-3">
        <NavLink to="/settings" onClick={onNavigate} className={({ isActive }) => clsx('nav-item', isActive && 'is-active')}>
          <Settings size={18} aria-hidden="true" />
          Settings
        </NavLink>
        <button
          type="button"
          className="nav-item w-full text-left"
          onClick={onToggleDesign}
          aria-pressed={designMode === 'prototype'}
          title="Prototype B visual direction. Prototype, not final."
          data-testid="design-toggle"
        >
          <Palette size={18} aria-hidden="true" />
          <span className="flex-1">Prototype B{designMode === 'prototype' ? ': on' : ''}</span>
          <span className="badge badge-glow px-1.5 text-[10px]">not final</span>
        </button>
        <p className="px-3 text-[11px] leading-snug text-soft" data-testid="design-toggle-note">
          Prototype, not final. The current design stays the default. Jatin picks later.
        </p>
        <div className="rounded-[12px] border border-line bg-surface px-3 py-3">
          <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.08em] text-glow">
            <ShieldCheck size={15} aria-hidden="true" />
            Private by design
          </div>
          <p className="mt-1.5 text-[12px] leading-relaxed text-glow">
            Your files and listening history stay on this PC. No account and no cloud sync.
          </p>
        </div>
        <p className="px-3 text-[11px] leading-snug text-soft" data-testid="pwa-preview-note">
          Mobile preview: install on a phone is not tested here. Jatin can test install on his phone.
        </p>
      </div>
    </nav>
  );
}

function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const rows: Array<{ keys: string[]; label: string }> = [
    { keys: ['Ctrl', 'K'], label: 'Go to search from anywhere' },
    { keys: ['/'], label: 'Go to search from anywhere' },
    { keys: ['Space'], label: 'Play or pause the current track' },
    { keys: ['M'], label: 'Mute or unmute' },
    { keys: ['L'], label: 'Like or unlike the current track' },
    { keys: ['←'], label: 'Seek back 5 seconds' },
    { keys: ['→'], label: 'Seek forward 5 seconds' },
    { keys: ['Ctrl', '←'], label: 'Previous track' },
    { keys: ['Ctrl', '→'], label: 'Next track' },
    { keys: ['Ctrl', '↑'], label: 'Volume up 5%' },
    { keys: ['Ctrl', '↓'], label: 'Volume down 5%' },
    { keys: ['Esc'], label: 'Close a dialog, menu, or clear search' },
  ];
  return (
    <AppDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Keyboard shortcuts"
      description="Shortcuts work when you are not typing in a field."
      testId="shortcuts-dialog"
    >
      <ul className="flex flex-col divide-y divide-line">
        {rows.map((row) => (
          <li key={row.label} className="flex items-center justify-between gap-4 py-2.5">
            <span className="text-[14px] text-ink">{row.label}</span>
            <span className="flex shrink-0 items-center gap-1">
              {row.keys.map((key) => (
                <kbd key={key}>{key}</kbd>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </AppDialog>
  );
}

export function AppShell() {
  const navigate = useNavigate();
  const location = useLocation();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [designMode, setDesignMode] = useState<'current' | 'prototype'>(() => {
    try {
      return window.localStorage.getItem('galaxy.design') === 'prototype' ? 'prototype' : 'current';
    } catch {
      return 'current';
    }
  });
  const online = useOnlineStatus();
  const standalone = useStandaloneDisplay();
  const toggleDesign = () => {
    setDesignMode((previous) => {
      const next = previous === 'prototype' ? 'current' : 'prototype';
      try {
        window.localStorage.setItem('galaxy.design', next);
      } catch {
        // The toggle still works for this window.
      }
      return next;
    });
  };

  const queryClient = useQueryClient();
  const { data: library } = useLibrary();
  const setResolver = usePlayerStore((state) => state.setResolver);
  const reconcileQueue = usePlayerStore((state) => state.reconcileQueue);
  const restoreSession = usePlayerStore((state) => state.restoreSession);
  const loadPlayerPrefs = usePlayerStore((state) => state.loadPlayerPrefs);
  const currentTrackId = usePlayerStore((state) => state.currentTrackId);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  useStatsEvents();

  // Keep the player pointed at the freshest library snapshot.
  useEffect(() => {
    if (!library) return;
    const map = new Map(library.tracks.map((track) => [track.id, track]));
    setResolver((id) => map.get(id));
    reconcileQueue(new Set(map.keys()));
    restoreSession();
  }, [library, setResolver, reconcileQueue, restoreSession]);

  useEffect(() => () => setResolver(null), [setResolver]);

  // EQ, crossfade, and ReplayGain live in the database so they survive a restart.
  useEffect(() => {
    void loadPlayerPrefs();
    const hooks = window as unknown as { __galaxyPlayer?: typeof usePlayerStore; __galaxyAudio?: typeof playerDebugSnapshot };
    hooks.__galaxyPlayer = usePlayerStore;
    hooks.__galaxyAudio = playerDebugSnapshot;
  }, [loadPlayerPrefs]);

  // OS media keys through the browser MediaSession API, when the platform supports it.
  const currentTrack = currentTrackId !== null ? library?.tracks.find((track) => track.id === currentTrackId) : undefined;
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      const session = navigator.mediaSession;
      if (typeof MediaMetadata !== 'undefined') {
        session.metadata = currentTrack
          ? new MediaMetadata({
              title: currentTrack.title,
              artist: currentTrack.artist,
              album: currentTrack.album || '',
              artwork: currentTrack.coverUrl ? [{ src: new URL(currentTrack.coverUrl, window.location.origin).href, sizes: '300x300' }] : [],
            })
          : null;
      }
      session.playbackState = isPlaying ? 'playing' : currentTrackId !== null ? 'paused' : 'none';
      session.setActionHandler('play', () => {
        const player = usePlayerStore.getState();
        if (!player.isPlaying) player.togglePlay();
      });
      session.setActionHandler('pause', () => {
        const player = usePlayerStore.getState();
        if (player.isPlaying) player.togglePlay();
      });
      session.setActionHandler('previoustrack', () => usePlayerStore.getState().previous());
      session.setActionHandler('nexttrack', () => usePlayerStore.getState().next());
      session.setActionHandler('seekto', (details) => {
        if (details.seekTime != null) usePlayerStore.getState().seek(details.seekTime * 1000);
      });
    } catch {
      // MediaSession is optional.
    }
  }, [currentTrack, currentTrackId, isPlaying]);

  // The mini player and playlist imports can change library rows in this window.
  useEffect(() => {
    const onChange = () => {
      void queryClient.invalidateQueries({ queryKey: ['library'] });
      void queryClient.invalidateQueries({ queryKey: ['mini-now-playing'] });
    };
    window.addEventListener('galaxy:library-changed', onChange);
    return () => window.removeEventListener('galaxy:library-changed', onChange);
  }, [queryClient]);

  // Tray menu, global shortcuts and OS media keys in the desktop shell emit this event.
  // They run the same player store actions as the main UI and MediaSession handlers.
  useEffect(() => {
    const events = tauriGlobal()?.event;
    if (!events?.listen) return;
    let unlisten: (() => void) | undefined;
    let stopped = false;
    const runAction = (raw: unknown) => {
      const action = typeof raw === 'string' ? raw : String((raw as { action?: string } | null)?.action || '');
      const player = usePlayerStore.getState();
      if (action === 'play_pause') {
        if (player.currentTrackId !== null || player.queue.length > 0) player.togglePlay();
      } else if (action === 'play') {
        if (!player.isPlaying && (player.currentTrackId !== null || player.queue.length > 0)) player.togglePlay();
      } else if (action === 'pause') {
        if (player.isPlaying) player.pause();
      } else if (action === 'next') {
        player.next();
      } else if (action === 'previous') {
        player.previous();
      } else if (action === 'volume_up') {
        player.setVolume(Math.min(1, Math.round((player.volume + 0.05) * 100) / 100));
      } else if (action === 'volume_down') {
        player.setVolume(Math.max(0, Math.round((player.volume - 0.05) * 100) / 100));
      }
    };
    void events
      .listen('galaxy://media-command', (event: { payload: unknown }) => runAction(event?.payload))
      .then((stop: () => void) => {
        if (stopped) stop();
        else unlisten = stop;
      })
      .catch(() => {});
    return () => {
      stopped = true;
      unlisten?.();
    };
  }, []);

  // MCP playback and EQ commands arrive through the local backend and run in this window.
  useEffect(() => {
    let busy = false;
    let stopped = false;
    const poll = async () => {
      if (busy || stopped) return;
      try {
        const { command } = await api.playerCommand();
        if (!command || busy) return;
        busy = true;
        try {
          const result = await executePlayerCommand(command);
          await api.ackPlayerCommand({ id: command.id, ok: true, result });
        } catch (error) {
          await api.ackPlayerCommand({ id: command.id, ok: false, error: error instanceof Error ? error.message : 'The command could not run.' });
        } finally {
          busy = false;
        }
      } catch {
        // The backend is not reachable; the next tick tries again.
      }
    };
    const timer = window.setInterval(() => void poll(), 600);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, []);

  // Report what is playing so MCP get_now_playing and music://player/now-playing are live.
  useEffect(() => {
    let lastSent = 0;
    let trailing: number | null = null;
    const send = () => {
      const now = Date.now();
      const wait = 900 - (now - lastSent);
      if (wait > 0) {
        // Throttle, but never drop the newest state: send it once the window passes.
        if (trailing === null) {
          trailing = window.setTimeout(() => {
            trailing = null;
            send();
          }, wait);
        }
        return;
      }
      lastSent = now;
      const state = usePlayerStore.getState();
      const track = state.currentTrackId !== null ? library?.tracks.find((entry) => entry.id === state.currentTrackId) : undefined;
      void api
        .reportPlayer({
          currentTrackId: state.currentTrackId,
          title: track?.title ?? null,
          artist: track?.artist ?? null,
          isPlaying: state.isPlaying,
          currentTimeMs: Math.round(state.currentTimeMs),
          durationMs: state.durationMs,
          queue: state.queue,
          queueIndex: state.queueIndex,
          volume: state.volume,
          shuffle: state.shuffle,
          repeatMode: state.repeatMode,
          eq: state.eq,
        })
        .catch(() => {});
    };
    send();
    const unsubscribe = usePlayerStore.subscribe((state, previous) => {
      if (
        state.currentTrackId !== previous.currentTrackId ||
        state.isPlaying !== previous.isPlaying ||
        state.queueIndex !== previous.queueIndex ||
        Math.abs(state.currentTimeMs - previous.currentTimeMs) >= 1000
      ) {
        send();
      }
    });
    const timer = window.setInterval(send, 4000);
    return () => {
      unsubscribe();
      window.clearInterval(timer);
      if (trailing !== null) window.clearTimeout(trailing);
    };
  }, [library]);

  useEffect(() => {
    setSheetOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const focusSearch = () => {
      const input = document.getElementById('search-input') as HTMLInputElement | null;
      if (location.pathname === '/search' && input) {
        input.focus();
        input.select();
        return;
      }
      navigate('/search');
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const typing = isTypingTarget(event.target);
      const key = event.key;

      if ((event.ctrlKey || event.metaKey) && !event.altKey && key.toLowerCase() === 'k') {
        event.preventDefault();
        focusSearch();
        return;
      }
      if (key === '/' && !typing && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        focusSearch();
        return;
      }
      const player = usePlayerStore.getState();
      const command = event.ctrlKey || event.metaKey;
      if (command && !event.altKey && !typing && (key === 'ArrowRight' || key === 'ArrowLeft')) {
        event.preventDefault();
        if (player.currentTrackId === null && player.queue.length === 0) return;
        if (key === 'ArrowRight') player.next();
        else player.previous();
        return;
      }
      if (command && !event.altKey && !typing && (key === 'ArrowUp' || key === 'ArrowDown')) {
        event.preventDefault();
        const next = Math.round(Math.min(1, Math.max(0, player.volume + (key === 'ArrowUp' ? 0.05 : -0.05))) * 100) / 100;
        player.setVolume(next);
        return;
      }
      if (typing || command || event.altKey) return;

      const target = event.target instanceof HTMLElement ? event.target : null;
      if (key === '?') {
        if (target?.closest('[role="dialog"]')) return;
        event.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      if (target?.closest('[role="dialog"], [role="menu"]')) return;

      if (key === 'l' || key === 'L') {
        const currentId = player.currentTrackId;
        const track = currentId != null ? library?.tracks.find((entry) => entry.id === currentId) : undefined;
        if (!track) return;
        event.preventDefault();
        const nextLiked = !track.liked;
        void api
          .setLiked(track.id, nextLiked)
          .then(() => {
            void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
            useUiStore.getState().showToast(nextLiked ? `Liked “${track.title}”.` : `Removed “${track.title}” from Liked Songs.`, 'success');
          })
          .catch(() => useUiStore.getState().showToast('The like could not be saved. Try again.', 'error'));
        return;
      }
      if (key === ' ') {
        if (target?.closest('button, a, [role="button"], [role="menuitem"], [role="slider"]')) return;
        event.preventDefault();
        if (player.currentTrackId !== null || player.queue.length > 0) player.togglePlay();
        return;
      }
      if (key === 'm' || key === 'M') {
        event.preventDefault();
        player.toggleMute();
        return;
      }
      if (key === 'ArrowRight') {
        if (player.currentTrackId === null) return;
        event.preventDefault();
        player.seek(player.currentTimeMs + 5000);
        return;
      }
      if (key === 'ArrowLeft') {
        if (player.currentTrackId === null) return;
        event.preventDefault();
        player.seek(player.currentTimeMs - 5000);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [location.pathname, navigate, library, queryClient]);

  return (
    <MotionConfig reducedMotion="user">
      <div
        className={clsx('min-h-screen', standalone && 'pwa-standalone', designMode === 'prototype' && 'design-prototype')}
        data-design={designMode}
        data-standalone={standalone ? 'true' : 'false'}
      >
        {standalone ? (
          <div className="pwa-standalone-bar" data-testid="pwa-standalone-bar">
            <div className="flex items-center justify-between gap-2">
              <BrandLockup compact />
              <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-glow">Installed-style preview</span>
            </div>
            <p className="mt-1 text-[11px] leading-snug text-soft">
              Mobile preview. Install on a phone is not tested here. Jatin can test install on his phone.
            </p>
          </div>
        ) : null}
        {!online ? (
          <div className="offline-banner" role="status" data-testid="offline-banner">
            <WifiOff size={15} className="shrink-0" aria-hidden="true" />
            Offline, showing cached library. Connect to load fresh data and make changes.
          </div>
        ) : null}
        <aside className="sidebar" aria-label="Sidebar">
          <NavLink to="/" className="mb-8 rounded-[8px] px-1 py-1" aria-label="Galaxy Music Library home">
            <BrandLockup />
          </NavLink>
          <NavLinks designMode={designMode} onToggleDesign={toggleDesign} />
        </aside>

        <header className="mobile-header">
          <NavLink to="/" className="rounded-[8px]" aria-label="Galaxy Music Library home">
            <BrandLockup compact />
          </NavLink>
          <RadixDialog.Root open={sheetOpen} onOpenChange={setSheetOpen}>
            <RadixDialog.Trigger asChild>
              <button type="button" className="icon-btn" aria-label="Open navigation menu" data-testid="open-mobile-nav">
                <Menu size={20} aria-hidden="true" />
              </button>
            </RadixDialog.Trigger>
            <RadixDialog.Portal>
              <RadixDialog.Overlay className="dialog-overlay" />
              <RadixDialog.Content className="sheet-content" aria-describedby={undefined}>
                <div className="mb-6 flex items-center justify-between gap-2">
                  <RadixDialog.Title className="sr-only">Navigation</RadixDialog.Title>
                  <BrandLockup compact />
                  <RadixDialog.Close asChild>
                    <button type="button" className="icon-btn" aria-label="Close navigation menu">
                      <X size={18} aria-hidden="true" />
                    </button>
                  </RadixDialog.Close>
                </div>
                <NavLinks onNavigate={() => setSheetOpen(false)} designMode={designMode} onToggleDesign={toggleDesign} />
              </RadixDialog.Content>
            </RadixDialog.Portal>
          </RadixDialog.Root>
        </header>

        <div className={clsx('app-shell', designMode === 'prototype' && 'design-prototype')}>
          {designMode === 'prototype' ? (
            <div className="prototype-banner" role="status" data-testid="prototype-banner">
              Prototype B visual direction. Prototype, not final. Jatin picks the final design later. The current design stays the default.
            </div>
          ) : null}
          <main id="main-content" className="app-content" tabIndex={-1}>
            <div className="app-content-inner">
              <Outlet />
            </div>
          </main>
        </div>

        <PlayerBar />
        <MetadataEditorDialog />
        <QualityEvidenceDialog />
        <RemoveTrackDialog />
        <PlaylistDialog />
        <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
        <Toaster />
      </div>
    </MotionConfig>
  );
}
