interface LogoProps {
  size?: number;
  className?: string;
}

export function LogoMark({ size = 32, className }: LogoProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true" className={className}>
      <circle cx="16" cy="16" r="7.5" fill="#7B2D8E" />
      <circle cx="13.4" cy="13.6" r="2.2" fill="#F4F0FF" />
      <ellipse cx="16" cy="16" rx="14" ry="5.6" transform="rotate(-28 16 16)" stroke="#C9A7EB" strokeWidth="1.3" opacity="0.85" />
      <circle cx="27.2" cy="9.2" r="1.8" fill="#F4F0FF" />
      <circle cx="4.6" cy="22.4" r="1.2" fill="#C9A7EB" />
    </svg>
  );
}

export function BrandLockup({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <LogoMark size={compact ? 28 : 34} />
      <div className="min-w-0">
        <div className="text-[20px] font-semibold leading-tight tracking-[-0.01em] text-ink">Galaxy</div>
        <div className="font-mono text-[12px] uppercase tracking-[0.14em] text-soft">Music Library</div>
      </div>
    </div>
  );
}
