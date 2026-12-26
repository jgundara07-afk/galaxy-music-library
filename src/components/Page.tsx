import { motion } from 'motion/react';
import type { ReactNode } from 'react';
import { clsx } from 'clsx';
import { Link } from 'react-router-dom';
import { formatTotalDuration, pluralize } from '../lib/format';
import { albumQualitySummaryForTracks } from '../lib/quality';
import { useLibrary } from '../lib/queries';
import type { Album } from '../lib/types';
import { Artwork } from './Artwork';

export function PageTransition({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25, ease: [0.2, 0.8, 0.2, 1] }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

interface PageHeaderProps {
  eyebrow?: string;
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

export function PageHeader({ eyebrow, title, subtitle, actions, className }: PageHeaderProps) {
  return (
    <header className={clsx('mb-7 flex flex-col gap-4 md:flex-row md:items-end md:justify-between', className)}>
      <div className="min-w-0">
        {eyebrow ? <div className="eyebrow mb-2">{eyebrow}</div> : null}
        <h1 className="page-title" data-testid="page-title">
          {title}
        </h1>
        {subtitle ? <div className="mt-2 text-[14px] text-soft">{subtitle}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-3">{actions}</div> : null}
    </header>
  );
}

export function MetaParts({ parts }: { parts: Array<string | null | undefined | false> }) {
  const clean = parts.filter(Boolean) as string[];
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {clean.map((part, index) => (
        <span key={`${part}-${index}`} className="inline-flex items-center gap-2">
          {index > 0 ? (
            <span className="text-soft" aria-hidden="true">
              /
            </span>
          ) : null}
          <span>{part}</span>
        </span>
      ))}
    </span>
  );
}

export function AlbumCard({ album }: { album: Album }) {
  const { data: library } = useLibrary();
  const albumTracks = (library?.tracks ?? []).filter((track) => track.albumId === album.id);
  const qualitySummary = albumQualitySummaryForTracks(albumTracks);
  return (
    <Link
      to={`/albums/${album.id}`}
      className="album-card group"
      data-testid={`album-card-${album.id}`}
      aria-label={`${album.title} by ${album.artist}, ${pluralize(album.trackCount, 'track')}`}
    >
      <Artwork src={album.coverUrl} alt={`${album.title} cover`} className="aspect-square w-full" />
      <div className="min-w-0 px-0.5">
        <div className="album-card-title transition-colors duration-150 group-hover:text-glow">{album.title}</div>
        <div className="mt-0.5 truncate text-[12px] text-soft">{album.artist}</div>
        <div className="mt-1 font-mono text-[12px] text-soft">
          {album.year ? `${album.year} / ` : ''}
          {pluralize(album.trackCount, 'track')}
        </div>
        {albumTracks.length > 0 ? (
          <div
            className="mt-1.5 text-[11px] leading-snug text-glow"
            data-testid={`album-quality-summary-${album.id}`}
            data-weakest={qualitySummary.weakestLabel || 'unknown'}
          >
            {qualitySummary.text}
          </div>
        ) : null}
      </div>
    </Link>
  );
}

export function albumDurationLabel(ms: number): string {
  return formatTotalDuration(ms);
}
