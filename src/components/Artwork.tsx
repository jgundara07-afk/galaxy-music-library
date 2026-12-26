import { useState } from 'react';
import { Disc3 } from 'lucide-react';
import { clsx } from 'clsx';

interface ArtworkProps {
  src?: string | null;
  alt: string;
  className?: string;
  glow?: boolean;
  rounded?: 'card' | 'control' | 'pill' | 'full';
  iconSize?: number;
  testId?: string;
}

function hashString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) hash = (hash * 31 + value.charCodeAt(i)) | 0;
  return Math.abs(hash);
}

const RADII = ['card', 'control', 'pill', 'full'] as const;
const RADIUS_CLASS: Record<(typeof RADII)[number], string> = {
  card: 'rounded-[12px]',
  control: 'rounded-[8px]',
  pill: 'rounded-full',
  full: 'rounded-full',
};

/**
 * Album art with a deterministic, art-directed fallback for tracks that have
 * no cover yet. The fallback uses a small orbital diagram rather than a
 * generic gradient placeholder.
 */
export function Artwork({ src, alt, className, glow = false, rounded = 'card', iconSize, testId }: ArtworkProps) {
  const [failed, setFailed] = useState(false);
  const showImage = Boolean(src) && !failed;
  const seed = hashString(alt || 'untitled');
  const rotation = (seed % 60) - 30;
  const offsetX = (seed % 11) - 5;
  const offsetY = ((seed >> 3) % 9) - 4;

  return (
    <div
      className={clsx('artwork-shell', RADIUS_CLASS[rounded], glow && 'artwork-glow', className)}
      data-testid={testId}
      data-artwork-fallback={showImage ? undefined : 'true'}
    >
      {showImage ? (
        <img src={src || undefined} alt={alt} loading="lazy" draggable={false} onError={() => setFailed(true)} />
      ) : (
        <div className="flex h-full w-full items-center justify-center" role={alt ? 'img' : undefined} aria-label={alt || undefined}>
          <svg viewBox="0 0 100 100" className="h-full w-full" aria-hidden="true" preserveAspectRatio="xMidYMid slice">
            <rect width="100" height="100" fill="#1B1530" />
            <g transform={`rotate(${rotation} 50 50)`}>
              <ellipse cx={50 + offsetX} cy={50 + offsetY} rx="34" ry="14" fill="none" stroke="#7B2D8E" strokeWidth="1.4" opacity="0.9" />
              <ellipse cx={50 + offsetX} cy={50 + offsetY} rx="24" ry="9" fill="none" stroke="#C9A7EB" strokeWidth="0.8" opacity="0.55" />
              <circle cx={50 + offsetX} cy={50 + offsetY} r="8.5" fill="#241B42" stroke="#C9A7EB" strokeWidth="1.1" />
              <circle cx={50 + offsetX - 2.4} cy={50 + offsetY - 2.2} r="2" fill="#C9A7EB" opacity="0.8" />
              <circle cx={50 + offsetX + 31} cy={50 + offsetY - 7} r="1.7" fill="#F4F0FF" />
            </g>
            <circle cx="17" cy="24" r="0.9" fill="#C9A7EB" opacity="0.8" />
            <circle cx="82" cy="76" r="1.1" fill="#F4F0FF" opacity="0.75" />
            <circle cx="27" cy="82" r="0.7" fill="#A99BC7" opacity="0.7" />
          </svg>
          {iconSize ? (
            <Disc3 size={iconSize} className="absolute text-glow" aria-hidden="true" />
          ) : null}
        </div>
      )}
    </div>
  );
}
