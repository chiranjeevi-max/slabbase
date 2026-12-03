import { Component, type ErrorInfo, type ReactNode } from "react";
import { Icon } from "./Icons";

interface State {
  error: Error | null;
}

/**
 * Last-resort recovery for a render failure. Storage and record errors are
 * handled by the typed IPC path; this boundary only catches UI crashes so the
 * window never becomes a blank rectangle with no way out.
 */
export class AppErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("SlabBase render failure", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <main className="fatal-error" role="alert">
        <span className="fatal-glyph">
          <Icon name="alert" size={26} strokeWidth={1.4} />
        </span>
        <h1>SlabBase hit an unexpected error</h1>
        <p>
          Your workspace file is safe. Reload the window to reopen it. If this
          repeats, copy the details below before reloading.
        </p>
        <pre className="fatal-detail" aria-label="Error details">
          {error.name}: {error.message}
        </pre>
        <div className="fatal-actions">
          <button
            type="button"
            className="button primary"
            onClick={() => window.location.reload()}
          >
            Reload Window
          </button>
          <button
            type="button"
            className="button"
            onClick={() => {
              void navigator.clipboard
                .writeText(`${error.name}: ${error.message}\n${error.stack ?? ""}`)
                .catch(() => undefined);
            }}
          >
            Copy Details
          </button>
        </div>
      </main>
    );
  }
}
