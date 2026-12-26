import { Component, useEffect, type ReactNode } from 'react';
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft } from 'lucide-react';
import { AppShell } from './components/AppShell';
import { Starfield } from './components/Starfield';
import { EmptyState, ErrorState } from './components/States';
import { LibraryPage } from './pages/LibraryPage';
import { AlbumsPage } from './pages/AlbumsPage';
import { AlbumDetailPage } from './pages/AlbumPage';
import { PlaylistsPage } from './pages/PlaylistsPage';
import { PlaylistDetailPage } from './pages/PlaylistPage';
import { SearchPage } from './pages/SearchPage';
import { AddMusicPage } from './pages/AddMusicPage';
import { ReviewPage } from './pages/ReviewPage';
import { SmartViewPage } from './pages/SmartViewPage';
import { ArtistPage } from './pages/ArtistPage';
import { NowPlayingPage } from './pages/NowPlayingPage';
import { StatsPage } from './pages/StatsPage';
import { TastePage } from './pages/TastePage';
import { MiniPlayerPage } from './pages/MiniPlayerPage';
import { UpgradePage } from './pages/UpgradePage';
import { SettingsPage } from './pages/SettingsPage';
import { flushForPageHide } from './lib/playStats';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, [pathname]);
  return null;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="app-content-inner" style={{ paddingTop: 48 }}>
          <ErrorState
            title="Something went wrong in this view"
            message={this.state.error.message || 'An unexpected error stopped this screen from rendering.'}
            recovery="Reload the window to try again. Your library files, playlists, and listening history are safe."
            onRetry={() => window.location.reload()}
          />
        </div>
      );
    }
    return this.props.children;
  }
}

function NotFoundPage() {
  return (
    <EmptyState
      icon={AlertTriangle}
      title="Page not found"
      description="That address does not match any screen in Galaxy Music Library. Head back to your library to keep listening."
      testId="not-found-state"
    >
      <Link to="/" className="btn btn-primary">
        <ArrowLeft size={16} aria-hidden="true" />
        Back to library
      </Link>
    </EmptyState>
  );
}

export function App() {
  useEffect(() => {
    const onHide = () => flushForPageHide();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushForPageHide();
    };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ScrollToTop />
        <div className="starfield" aria-hidden="true">
          <Starfield />
        </div>
        <AppErrorBoundary>
          <Routes>
            <Route path="/mini-player" element={<MiniPlayerPage />} />
            <Route element={<AppShell />}>
              <Route path="/" element={<LibraryPage />} />
              <Route path="/albums" element={<AlbumsPage />} />
              <Route path="/albums/:albumId" element={<AlbumDetailPage />} />
              <Route path="/playlists" element={<PlaylistsPage />} />
              <Route path="/playlists/:playlistId" element={<PlaylistDetailPage />} />
              <Route path="/search" element={<SearchPage />} />
              <Route path="/add" element={<AddMusicPage />} />
              <Route path="/review" element={<ReviewPage />} />
              <Route path="/views/:viewKey" element={<SmartViewPage />} />
              <Route path="/artists/:artistId" element={<ArtistPage />} />
              <Route path="/now-playing" element={<NowPlayingPage />} />
              <Route path="/upgrade" element={<UpgradePage />} />
              <Route path="/stats" element={<StatsPage />} />
              <Route path="/taste" element={<TastePage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes>
        </AppErrorBoundary>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
