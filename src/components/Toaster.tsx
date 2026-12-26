import * as RadixToast from '@radix-ui/react-toast';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { useUiStore, type ToastItem } from '../lib/uiStore';

function ToastRow({ toast, onDismiss }: { toast: ToastItem; onDismiss: (id: number) => void }) {
  const icon =
    toast.tone === 'success' ? (
      <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-glow" aria-hidden="true" />
    ) : toast.tone === 'error' ? (
      <AlertCircle size={18} className="mt-0.5 shrink-0 text-rose" aria-hidden="true" />
    ) : (
      <Info size={18} className="mt-0.5 shrink-0 text-glow" aria-hidden="true" />
    );
  return (
    <RadixToast.Root
      className="toast-root"
      duration={toast.tone === 'error' ? 6500 : 4000}
      onOpenChange={(open) => {
        if (!open) onDismiss(toast.id);
      }}
    >
      {icon}
      <RadixToast.Description className="min-w-0 flex-1 leading-snug">{toast.message}</RadixToast.Description>
      <RadixToast.Close asChild>
        <button type="button" className="icon-btn -mr-1 -mt-1 h-7 w-7" aria-label="Dismiss notification">
          <X size={14} aria-hidden="true" />
        </button>
      </RadixToast.Close>
    </RadixToast.Root>
  );
}

export function Toaster() {
  const toasts = useUiStore((state) => state.toasts);
  const dismissToast = useUiStore((state) => state.dismissToast);
  return (
    <RadixToast.Provider swipeDirection="right" label="Notifications">
      {toasts.map((toast) => (
        <ToastRow key={toast.id} toast={toast} onDismiss={dismissToast} />
      ))}
      <RadixToast.Viewport className="toast-viewport" />
    </RadixToast.Provider>
  );
}
