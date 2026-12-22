import React from "react";

type State = { hasError: boolean; message: string };

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  state: State = { hasError: false, message: "" };

  static getDerivedStateFromError(error: unknown): State {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  componentDidCatch(error: unknown) {
    console.error("Orbit render error:", error);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="error-fallback" role="alert">
        <h2>界面出现意外异常</h2>
        <p>本地 CLI 与配置均未受影响，可尝试重载界面或清除异常缓存后恢复。</p>
        {this.state.message && (
          <pre className="log-block">{this.state.message}</pre>
        )}
        <div className="error-fallback-actions">
          <button
            className="btn-primary"
            onClick={() => window.location.reload()}
          >
            重载界面
          </button>
          <button
            className="btn-ghost"
            onClick={() => {
              try {
                localStorage.clear();
              } catch {
                /* ignore */
              }
              window.location.reload();
            }}
          >
            清空界面缓存并重载
          </button>
        </div>
      </div>
    );
  }
}
