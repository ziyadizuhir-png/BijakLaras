import { useEffect, useId, useRef, type ReactNode } from 'react';

export interface BottomSheetProps {
  open: boolean;
  title: string;
  eyebrow?: string;
  closeAriaLabel: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Accessible Quiet Precision modal sheet built on native `<dialog>` + `showModal()`
 * with `closedby="any"` and Safari pointer outside-rect light-dismiss fallback.
 */
export function BottomSheet({
  open,
  title,
  eyebrow,
  closeAriaLabel,
  onClose,
  children,
}: BottomSheetProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Sync native Esc / closedby="any" dismissal back to React state
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = '';
      if (open) {
        onClose();
      }
    };

    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, [open, onClose]);

  // Safari fallback for light-dismiss where `HTMLDialogElement.prototype.closedBy` is missing
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };

    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && dialog.open) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
      className="bl-sheet"
    >
      <div
        className="w-full rounded-t-[28px] bg-[var(--color-canvas)] border-t border-x border-[var(--color-border-strong)] flex flex-col max-h-[90dvh] shadow-[0_-18px_60px_rgba(0,0,0,0.8)]"
        style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}
      >
        <div className="flex justify-center pt-2.5 pb-1" aria-hidden="true">
          <span className="h-1 w-9 rounded-full bg-[var(--color-paper)]/20" />
        </div>

        <header className="flex items-center justify-between px-5 pt-1.5 pb-3.5 border-b border-[var(--color-border-hairline)]">
          <div className="min-w-0">
            {eyebrow && <div className="bl-mono-label mb-0.5">{eyebrow}</div>}
            <h1
              id={titleId}
              className="text-[20px] font-semibold tracking-[-0.03em] leading-tight text-[var(--color-text-primary)] truncate"
            >
              {title}
            </h1>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={closeAriaLabel}
            className="h-11 w-11 -mr-1 rounded-full bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-border-strong)] active:scale-95 transition flex items-center justify-center shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-signal)]"
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path
                d="M3 3L11 11M11 3L3 11"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </header>

        <div className="overflow-y-auto px-5 pt-4 pb-2 space-y-4">{open ? children : null}</div>
      </div>
    </dialog>
  );
}
