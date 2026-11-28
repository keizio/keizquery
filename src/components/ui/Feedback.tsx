import type { ReactNode } from "react";
import { CircleExclamationPoint, LoaderCircle } from "lucide-react";
import clsx from "clsx";
import { errorText } from "../../lib/ipc";

export function Spinner({ size = 14, label }: { size?: number; label?: string }) {
  return (
    <span className="spinner" role={label ? "status" : undefined} aria-label={label}>
      <LoaderCircle size={size} className="spin" aria-hidden="true" />
    </span>
  );
}

export function ErrorState({
  error,
  onRetry,
  compact = false,
}: {
  error: unknown;
  onRetry?: () => void;
  compact?: boolean;
}) {
  const e = errorText(error);
  const detail =
    typeof error === "object" && error !== null && "detail" in error
      ? String((error as { detail?: unknown }).detail ?? "")
      : "";
  return (
    <div className={clsx("error-state", compact && "error-state-compact")} role="alert">
      <CircleExclamationPoint size={compact ? 14 : 18} aria-hidden="true" />
      <div className="error-copy">
        <span className="error-title">{compact ? "Failed" : "Could not load this view"}</span>
        <span className="error-detail">{e}</span>
        {detail ? <span className="error-detail error-detail-extra">{detail}</span> : null}
      </div>
      {onRetry ? (
        <button type="button" className="btn btn-sm" onClick={onRetry}>
          Retry
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  message,
  action,
  compact = false,
}: {
  icon?: ReactNode;
  title: string;
  message?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={clsx("empty-state", compact && "empty-state-compact")}>
      {icon ? (
        <span className="empty-icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className="empty-title">{title}</span>
      {message ? <span className="empty-message">{message}</span> : null}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

export function LoadingBlock({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="loading-block" role="status">
      <Spinner size={16} />
      <span>{label}</span>
    </div>
  );
}

export function Badge({
  children,
  tone = "muted",
  title,
}: {
  children: ReactNode;
  tone?: "muted" | "accent" | "danger" | "ok";
  title?: string;
}) {
  return (
    <span className={`badge badge-${tone}`} title={title}>
      {children}
    </span>
  );
}
