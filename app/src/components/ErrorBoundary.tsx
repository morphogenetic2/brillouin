import React from 'react';

interface ErrorBoundaryProps {
  label?: string;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`[ErrorBoundary${this.props.label ? `:${this.props.label}` : ''}]`, error, info);
  }

  render(): React.ReactNode {
    if (this.state.error) {
      return (
        <div
          className="error-banner"
          role="alert"
          style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 8, margin: 12 }}
        >
          <strong>
            {this.props.label ? `${this.props.label} encountered an error` : 'Something went wrong'}
          </strong>
          <div className="mono" style={{ fontSize: 11, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
            {this.state.error.message}
          </div>
          <button
            type="button"
            className="small"
            onClick={() => this.setState({ error: null })}
          >
            Try again
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
