import {
  useEffect,
  useId,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import clsx from "clsx";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Nested dialogs (for example import → truncate confirm) share document
// listeners, so only the topmost one may react to Escape or trap Tab.
const dialogStack: symbol[] = [];

interface DialogProps {
  title: string;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number | string;
  className?: string;
  busy?: boolean;
  closeOnBackdrop?: boolean;
}

export function Dialog({
  title,
  subtitle,
  onClose,
  children,
  footer,
  width = 480,
  className,
  busy = false,
  closeOnBackdrop = true,
}: DialogProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  const busyRef = useRef(busy);
  closeRef.current = onClose;
  busyRef.current = busy;

  useEffect(() => {
    restoreRef.current = document.activeElement as HTMLElement | null;
    const stackId = Symbol("dialog");
    dialogStack.push(stackId);
    const panel = panelRef.current;
    if (!panel) {
      dialogStack.pop();
      return;
    }
    const first =
      panel.querySelector<HTMLElement>("[data-autofocus]") ??
      panel.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();

    const isTop = () => dialogStack[dialogStack.length - 1] === stackId;

    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTop()) return;
      // A palette or context menu above the dialog owns Escape and Tab.
      if (document.querySelector(".palette-backdrop, .context-menu")) return;
      if (event.key === "Escape" && !busyRef.current) {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement,
      );
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const firstEl = focusable[0];
      const lastEl = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === firstEl) {
        event.preventDefault();
        lastEl.focus();
      } else if (!event.shiftKey && document.activeElement === lastEl) {
        event.preventDefault();
        firstEl.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      const index = dialogStack.indexOf(stackId);
      if (index >= 0) dialogStack.splice(index, 1);
      document.body.style.overflow = previousOverflow;
      restoreRef.current?.focus();
    };
    // Mount-only: focus must not jump back to the first field when a parent
    // re-renders while the user is typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onBackdrop = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || busy || !closeOnBackdrop) return;
    if (document.querySelector(".context-menu, .palette-backdrop")) return;
    onClose();
  };

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onBackdrop}>
      <div
        ref={panelRef}
        className={clsx("dialog", className)}
        style={{ width }}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className="dialog-head">
          <div className="dialog-title-group">
            <h2 id={titleId} className="dialog-title">
              {title}
            </h2>
            {subtitle ? <p className="dialog-subtitle">{subtitle}</p> : null}
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Close dialog"
            onClick={onClose}
            disabled={busy}
          >
            <X size={15} />
          </button>
        </header>
        <div className="dialog-body">{children}</div>
        {footer ? <footer className="dialog-foot">{footer}</footer> : null}
      </div>
    </div>,
    document.body,
  );
}
