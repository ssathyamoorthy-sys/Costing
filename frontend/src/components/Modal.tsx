import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Alert } from './Alert';

const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

// `error` shows at the top of the dialog itself: an error raised while a dialog is open would otherwise
// appear on the page behind it, where it can't be seen.
export function Modal({ title, onClose, children, wide, error }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; error?: string | null }) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const pressedBackdrop = useRef(false);
  // Call sites pass an inline arrow function for onClose, so its identity changes on every
  // parent render (e.g. every keystroke in a sibling field). Keeping it in a ref read by the
  // handler below lets the setup effect run once per modal instance (mount only) instead of
  // re-running - and re-stealing focus - on every unrelated re-render.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    // Focus something inside the dialog as soon as it opens, so keyboard/screen-reader
    // users land inside it rather than on whatever was focused on the page behind it: the field
    // marked data-first-focus, or else the first one.
    const dialog = dialogRef.current;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const firstFocusable = dialog?.querySelector<HTMLElement>('[data-first-focus]') ?? dialog?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    (firstFocusable ?? dialog)?.focus();

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab' || !dialog) return;
      // Simple focus trap: cycle Tab/Shift+Tab between the dialog's first and last
      // focusable elements instead of letting focus escape to the page behind it.
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previouslyFocused?.focus();
    };
  }, []);

  return (
    // Closes only when the press both starts and ends on the backdrop - dragging to select text in a field
    // and letting go outside the dialog must not throw the form away.
    <div className="modal-overlay" onMouseDown={(e) => (pressedBackdrop.current = e.target === e.currentTarget)} onClick={(e) => e.target === e.currentTarget && pressedBackdrop.current && onClose()}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={dialogRef}>
        <h3 id={titleId}>{title}</h3>
        {error && <Alert type="error">{error}</Alert>}
        {children}
      </div>
    </div>
  );
}
