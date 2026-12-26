import * as RadixDialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { clsx } from 'clsx';

interface AppDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  className?: string;
  headerExtra?: ReactNode;
  testId?: string;
}

export function AppDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  wide = false,
  className,
  headerExtra,
  testId,
}: AppDialogProps) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="dialog-overlay" />
        <RadixDialog.Content className={clsx('dialog-content', wide && 'dialog-wide', className)} data-testid={testId}>
          <RadixDialog.Close asChild>
            <button type="button" className="icon-btn dialog-close" aria-label="Close dialog">
              <X size={18} aria-hidden="true" />
            </button>
          </RadixDialog.Close>
          <div className="pr-10">
            {headerExtra}
            <RadixDialog.Title className="section-title">{title}</RadixDialog.Title>
            {description ? (
              <RadixDialog.Description className="mt-2 text-[14px] leading-relaxed text-glow">{description}</RadixDialog.Description>
            ) : (
              <RadixDialog.Description className="sr-only">{title}</RadixDialog.Description>
            )}
          </div>
          <div className="mt-5">{children}</div>
          {footer ? <div className="mt-6 flex flex-wrap items-center justify-end gap-3">{footer}</div> : null}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
