import { Component, type ReactNode } from "react";
import { CircleExclamationPoint, RotateCcw } from "lucide-react";

interface Props {
  children: ReactNode;
  label?: string;
}

interface State {
  error: Error | null;
}

/**
 * Last line of defence: a malformed result from the Rust side must show an
 * error panel, not a blank window.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crash-panel" role="alert">
        <CircleExclamationPoint size={20} aria-hidden="true" />
        <div className="crash-copy">
          <strong>{this.props.label ?? "This view crashed"}</strong>
          <span className="mono">{this.state.error.message}</span>
          <p>
            Reload the view or reopen the tab. If a write was in flight, refresh the table before
            retrying.
          </p>
        </div>
        <div className="crash-actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => this.setState({ error: null })}
          >
            <RotateCcw size={12} /> Try again
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => window.location.reload()}
          >
            Reload window
          </button>
        </div>
      </div>
    );
  }
}
