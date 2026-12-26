import { useId, useState } from 'react';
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

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RADII = ['card', 'control', 'pill', 'full'] as const;
const RADIUS_CLASS: Record<(typeof RADII)[number], string> = {
  card: 'rounded-[12px]',
  control: 'rounded-[8px]',
  pill: 'rounded-full',
  full: 'rounded-full',
};

/** Fallback cover palettes stay inside the Galaxy tokens: ground, surface, raised, tyrian, bright, glow, ink. */
const FALLBACK_PALETTES = [
  { top: '#241B42', bottom: '#120E1E', a: '#7B2D8E', b: '#C9A7EB', c: '#F4F0FF' },
  { top: '#1F1A3D', bottom: '#100E24', a: '#A855F7', b: '#C9A7EB', c: '#F4F0FF' },
  { top: '#2A1840', bottom: '#140E22', a: '#C4558F', b: '#E3B7F0', c: '#F4F0FF' },
  { top: '#122A3A', bottom: '#0E1424', a: '#3E8FA8', b: '#B7E3F0', c: '#F4F0FF' },
  { top: '#2C2148', bottom: '#120E1E', a: '#6C5CE0', b: '#B9A7EB', c: '#F4F0FF' },
  { top: '#33203A', bottom: '#150E20', a: '#B455A8', b: '#EBC7E3', c: '#F4F0FF' },
  { top: '#1B2B46', bottom: '#100E1E', a: '#5B7FD6', b: '#B9CBF0', c: '#F4F0FF' },
  { top: '#2A2230', bottom: '#120E1E', a: '#9A6B3F', b: '#EBD0A7', c: '#F4F0FF' },
] as const;

/**
 * Album art with a deterministic fallback cover for tracks that have no cover
 * file yet. The fallback varies by album/track name hash: palette, layout and
 * stars change so a library does not show one repeated icon wall. Real cover
 * files are shown unchanged.
 */
export function Artwork({ src, alt, className, glow = false, rounded = 'card', iconSize, testId }: ArtworkProps) {
  const [failed, setFailed] = useState(false);
  const uid = useId().replace(/:/g, '');
  const showImage = Boolean(src) && !failed;
  const seed = hashString(alt || 'untitled');
  const rand = mulberry32(seed ^ 0x9e3779b9);
  const palette = FALLBACK_PALETTES[seed % FALLBACK_PALETTES.length];
  const variant = Math.floor(rand() * 4);
  const rotation = (seed % 140) - 70;
  const cx = 32 + rand() * 36;
  const cy = 32 + rand() * 36;
  const ringA = 22 + rand() * 16;
  const ringB = 8 + rand() * 9;
  const ringC = 3 + rand() * 3;
  const planetR = 6 + rand() * 7;
  const stars = Array.from({ length: 7 }, () => ({
    x: 6 + rand() * 88,
    y: 6 + rand() * 88,
    r: 0.5 + rand() * 1.1,
    o: 0.45 + rand() * 0.45,
    tone: rand() > 0.55 ? palette.c : palette.b,
  }));
  const arcShift = 16 + rand() * 30;
  const gradId = `galaxy-fallback-bg-${uid}`;
  const glowId = `galaxy-fallback-glow-${uid}`;

  return (
    <div
      className={clsx('artwork-shell', RADIUS_CLASS[rounded], glow && 'artwork-glow', className)}
      data-testid={testId}
      data-artwork-fallback={showImage ? undefined : 'true'}
      data-artwork-variant={showImage ? undefined : `${seed % FALLBACK_PALETTES.length}-${variant}`}
    >
      {showImage ? (
        <img src={src || undefined} alt={alt} loading="lazy" draggable={false} onError={() => setFailed(true)} />
      ) : (
        <div className="flex h-full w-full items-center justify-center" role={alt ? 'img' : undefined} aria-label={alt || undefined}>
          <svg viewBox="0 0 100 100" className="h-full w-full" aria-hidden="true" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={palette.top} />
                <stop offset="100%" stopColor={palette.bottom} />
              </linearGradient>
              <radialGradient id={glowId} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor={palette.a} stopOpacity="0.7" />
                <stop offset="100%" stopColor={palette.a} stopOpacity="0" />
              </radialGradient>
            </defs>
            <rect width="100" height="100" fill={`url(#${gradId})`} />
            <circle cx={cx} cy={cy} r={ringA + 12} fill={`url(#${glowId})`} />

            {variant === 0 ? (
              <g transform={`rotate(${rotation} ${cx} ${cy})`}>
                <ellipse cx={cx} cy={cy} rx={ringA} ry={ringB} fill="none" stroke={palette.a} strokeWidth="1.6" opacity="0.95" />
                <ellipse cx={cx} cy={cy} rx={ringA * 0.7} ry={ringC * 2} fill="none" stroke={palette.b} strokeWidth="0.8" opacity="0.65" />
                <circle cx={cx} cy={cy} r={planetR} fill={palette.top} stroke={palette.b} strokeWidth="1.1" />
                <circle cx={cx - planetR * 0.3} cy={cy - planetR * 0.28} r={planetR * 0.22} fill={palette.b} opacity="0.85" />
                <circle cx={Math.min(92, cx + ringA)} cy={cy - 5} r="1.6" fill={palette.c} />
              </g>
            ) : variant === 1 ? (
              <g>
                <circle cx={cx} cy={cy} r={ringA * 0.85} fill={palette.a} opacity="0.28" />
                <circle cx={cx} cy={cy} r={planetR} fill={palette.top} stroke={palette.b} strokeWidth="1" />
                <ellipse cx={cx} cy={cy} rx={ringA} ry={ringC * 1.6} fill="none" stroke={palette.b} strokeWidth="1.4" opacity="0.8" transform={`rotate(${rotation * 0.5 + 20} ${cx} ${cy})`} />
                <path
                  d={`M ${cx - ringA * 0.8} ${cy + arcShift * 0.5} Q ${cx} ${cy - arcShift} ${cx + ringA * 0.8} ${cy + arcShift * 0.5}`}
                  fill="none"
                  stroke={palette.a}
                  strokeWidth="1.2"
                  opacity="0.75"
                />
                <circle cx={cx} cy={cy - ringA * 0.55} r="1.3" fill={palette.c} />
              </g>
            ) : variant === 2 ? (
              <g>
                <path
                  d={`M 0 ${100 - arcShift * 1.6} Q 50 ${60 - arcShift * 0.4} 100 ${100 - arcShift * 1.1} L 100 100 L 0 100 Z`}
                  fill={palette.a}
                  opacity="0.32"
                />
                <path
                  d={`M 0 ${100 - arcShift * 1.1} Q 50 ${70 - arcShift * 0.2} 100 ${100 - arcShift * 0.6}`}
                  fill="none"
                  stroke={palette.b}
                  strokeWidth="1"
                  opacity="0.8"
                />
                <circle cx={cx} cy={cy - arcShift * 0.4} r={planetR * 0.9} fill={`url(#${glowId})`} stroke={palette.b} strokeWidth="1.1" />
                <circle cx={cx} cy={cy - arcShift * 0.4} r={planetR * 0.35} fill={palette.c} opacity="0.85" />
              </g>
            ) : (
              <g>
                <polyline
                  points={`${cx - ringA * 0.7},${cy + 6} ${cx - ringA * 0.2},${cy - ringB} ${cx + ringA * 0.25},${cy + 3} ${cx + ringA * 0.7},${cy - ringC * 2.2}`}
                  fill="none"
                  stroke={palette.b}
                  strokeWidth="0.9"
                  opacity="0.7"
                />
                <circle cx={cx - ringA * 0.7} cy={cy + 6} r={planetR * 0.55} fill={palette.b} />
                <circle cx={cx - ringA * 0.2} cy={cy - ringB} r="1.8" fill={palette.c} />
                <circle cx={cx + ringA * 0.25} cy={cy + 3} r="1.4" fill={palette.a} />
                <circle cx={cx + ringA * 0.7} cy={cy - ringC * 2.2} r="1.1" fill={palette.c} opacity="0.9" />
                <circle cx={cx + 4} cy={cy + ringA * 0.55} r={ringA * 0.5} fill="none" stroke={palette.a} strokeWidth="1.1" opacity="0.55" />
              </g>
            )}

            {stars.map((star, index) => (
              <circle key={index} cx={star.x} cy={star.y} r={star.r} fill={star.tone} opacity={star.o} />
            ))}
          </svg>
          {iconSize ? <Disc3 size={iconSize} className="absolute text-glow" aria-hidden="true" /> : null}
        </div>
      )}
    </div>
  );
}
