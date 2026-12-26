import type { LucideIcon } from 'lucide-react';
import { AlertTriangle, LoaderCircle, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { clsx } from 'clsx';

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  children?: ReactNode;
  className?: string;
  compact?: boolean;
  testId?: string;
}

export function EmptyState({ icon: Icon, title, description, children, className, compact = false, testId }: EmptyStateProps) {
  return (
    <div
      className={clsx(
        'panel flex flex-col items-center text-center',
        compact ? 'px-5 py-8' : 'px-6 py-12 md:py-16',
        className,
      )}
      data-testid={testId}
    >
      <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-full border border-line bg-raised">
        <Icon size={24} className="text-glow" aria-hidden="true" />
      </div>
      <h2 className="section-title">{title}</h2>
      <p className="mt-2 max-w-md text-[14px] leading-relaxed text-glow">{description}</p>
      {children ? <div className="mt-6 flex flex-wrap items-center justify-center gap-3">{children}</div> : null}
    </div>
  );
}

export function ErrorState({
  title = 'Something went wrong',
  message,
  recovery,
  onRetry,
  className,
}: {
  title?: string;
  message: string;
  recovery?: string;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <div className={clsx('panel flex flex-col items-start gap-3 px-5 py-6', className)} role="alert">
      <div className="flex items-center gap-3">
        <AlertTriangle size={20} className="text-rose" aria-hidden="true" />
        <h2 className="text-[16px] font-semibold text-ink">{title}</h2>
      </div>
      <p className="text-[14px] text-ink">{message}</p>
      {recovery ? <p className="text-[14px] text-glow">{recovery}</p> : null}
      {onRetry ? (
        <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
          <RefreshCw size={14} aria-hidden="true" />
          Try again
        </button>
      ) : null}
    </div>
  );
}

export function LoadingState({ label = 'Loading', className }: { label?: string; className?: string }) {
  return (
    <div className={clsx('panel flex items-center gap-3 px-5 py-8 text-glow', className)} role="status" aria-live="polite">
      <LoaderCircle size={18} className="spin text-glow" aria-hidden="true" />
      <span className="text-[14px]">{label}</span>
    </div>
  );
}

export function LibrarySkeleton() {
  return (
    <div className="flex flex-col gap-3" role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">Loading your library</span>
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="flex h-14 items-center gap-3 rounded-[8px] px-3" aria-hidden="true">
          <div className="h-8 w-8 rounded-[8px] bg-surface" />
          <div className="h-10 w-10 rounded-[8px] bg-surface" />
          <div className="flex flex-1 flex-col gap-2">
            <div className="h-3 w-1/3 rounded bg-surface" />
            <div className="h-2.5 w-1/5 rounded bg-surface" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function SectionHeading({
  title,
  count,
  action,
  className,
  id,
}: {
  title: string;
  count?: string;
  action?: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <div className={clsx('mb-3 flex flex-wrap items-center justify-between gap-3', className)}>
      <div className="flex items-baseline gap-3">
        <h2 className="section-title" id={id}>
          {title}
        </h2>
        {count ? <span className="font-mono text-[12px] text-soft">{count}</span> : null}
      </div>
      {action}
    </div>
  );
}
