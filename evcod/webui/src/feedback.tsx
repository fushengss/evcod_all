import { useEffect } from 'react';
import { create } from 'zustand';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { cx } from './lib';

export type ToastKind = 'success' | 'error' | 'info';

type Toast = { id: string; kind: ToastKind; title: string; detail?: string };

type ToastStore = {
  toasts: Toast[];
  push: (toast: Omit<Toast, 'id'>) => void;
  dismiss: (id: string) => void;
};

const TOAST_TTL: Record<ToastKind, number> = { success: 3800, info: 4200, error: 6500 };

const useToastStore = create<ToastStore>((set) => ({
  toasts: [],
  push: (toast) => {
    const id = crypto.randomUUID();
    set((state) => ({ toasts: [...state.toasts.slice(-4), { id, ...toast }] }));
    window.setTimeout(() => {
      set((state) => ({ toasts: state.toasts.filter((item) => item.id !== id) }));
    }, TOAST_TTL[toast.kind]);
  },
  dismiss: (id) => set((state) => ({ toasts: state.toasts.filter((item) => item.id !== id) })),
}));

/** Push a toast from anywhere — no React context required. */
export function toast(title: string, kind: ToastKind = 'info', detail?: string): void {
  useToastStore.getState().push({ title, kind, detail });
}

/** Convenience for surfacing a caught error as an error toast. */
export function toastError(error: unknown, fallback = 'Something went wrong'): void {
  const message = error instanceof Error ? error.message : fallback;
  toast(fallback, 'error', message === fallback ? undefined : message);
}

type ConfirmRequest = {
  id: string;
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel: string;
  danger: boolean;
  resolve: (value: boolean) => void;
};

type ConfirmStore = {
  request?: ConfirmRequest;
  ask: (options: {
    title: string;
    message?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    danger?: boolean;
  }) => Promise<boolean>;
  settle: (id: string, value: boolean) => void;
};

const useConfirmStore = create<ConfirmStore>((set, get) => ({
  request: undefined,
  ask: (options) =>
    new Promise<boolean>((resolve) => {
      // Only one confirm can be live; auto-cancel any previous prompt.
      const previous = get().request;
      if (previous) previous.resolve(false);
      set({
        request: {
          id: crypto.randomUUID(),
          title: options.title,
          message: options.message,
          confirmLabel: options.confirmLabel ?? 'Confirm',
          cancelLabel: options.cancelLabel ?? 'Cancel',
          danger: options.danger ?? false,
          resolve,
        },
      });
    }),
  settle: (id, value) => {
    const request = get().request;
    if (!request || request.id !== id) return;
    request.resolve(value);
    set({ request: undefined });
  },
}));

/** Open a modal confirm and resolve to the user's choice. */
export function confirmDialog(options: {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}): Promise<boolean> {
  return useConfirmStore.getState().ask(options);
}

const TOAST_ICON = { success: CheckCircle2, error: AlertTriangle, info: Info } as const;

/** Mounts toast stack + confirm modal. Render once near the app root. */
export function FeedbackHost() {
  const toasts = useToastStore((state) => state.toasts);
  const dismiss = useToastStore((state) => state.dismiss);
  const request = useConfirmStore((state) => state.request);
  const settle = useConfirmStore((state) => state.settle);

  useEffect(() => {
    if (!request) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') settle(request.id, false);
      if (event.key === 'Enter') settle(request.id, true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [request, settle]);

  return (
    <>
      <div className="toast-stack" aria-live="polite">
        {toasts.map((item) => {
          const Icon = TOAST_ICON[item.kind];
          return (
            <div className={cx('toast', item.kind)} key={item.id} role="status">
              <Icon size={16} className="toast-icon" />
              <div className="toast-body">
                <strong>{item.title}</strong>
                {item.detail ? <span>{item.detail}</span> : null}
              </div>
              <button className="toast-close" aria-label="Dismiss" onClick={() => dismiss(item.id)}>
                <X size={13} />
              </button>
            </div>
          );
        })}
      </div>
      {request ? (
        <div className="picker-backdrop confirm-backdrop" role="presentation" onMouseDown={() => settle(request.id, false)}>
          <div className="confirm-dialog" role="alertdialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
            <strong className="confirm-title">{request.title}</strong>
            {request.message ? <p className="confirm-message">{request.message}</p> : null}
            <div className="confirm-actions">
              <button onClick={() => settle(request.id, false)}>{request.cancelLabel}</button>
              <button
                className={cx('primary-action', request.danger && 'danger-action')}
                autoFocus
                onClick={() => settle(request.id, true)}
              >
                {request.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
