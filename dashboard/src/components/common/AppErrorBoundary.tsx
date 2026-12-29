import React from 'react';

interface AppErrorBoundaryState {
  hasError: boolean;
}

interface AppErrorBoundaryProps {
  children: React.ReactNode;
}

/**
 * Last-resort UI boundary for unexpected render/lifecycle errors.
 * Firebase route-level reporting remains enabled in App.tsx.
 */
export class AppErrorBoundary extends React.Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  declare readonly props: Readonly<AppErrorBoundaryProps>;

  constructor(props: AppErrorBoundaryProps) {
    super(props);
    this.props = props;
  }

  state: AppErrorBoundaryState = {hasError: false};

  static getDerivedStateFromError(): AppErrorBoundaryState {
    return {hasError: true};
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    // Do not include user records, tokens, or other application data in this log.
    console.error('Dashboard rendering failed:', error, errorInfo.componentStack);
  }

  private handleReload = (): void => {
    window.location.reload();
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <main
          dir="rtl"
          role="alert"
          className="flex min-h-screen items-center justify-center bg-[#090b10] px-6 py-12 text-zinc-100"
        >
          <section className="w-full max-w-lg rounded-2xl border border-white/10 bg-white/[0.04] p-8 text-center shadow-2xl">
            <h1 className="mb-3 text-2xl font-bold">حدث خطأ غير متوقع</h1>
            <p className="mb-6 leading-8 text-zinc-400">
              تعذر عرض الصفحة بشكل سليم. يمكنك إعادة تحميل لوحة التحكم والمحاولة مرة أخرى.
            </p>
            <button
              type="button"
              onClick={this.handleReload}
              className="rounded-xl bg-amber-400 px-6 py-3 font-bold text-black transition hover:bg-amber-300 focus:outline-none focus:ring-2 focus:ring-amber-300 focus:ring-offset-2 focus:ring-offset-[#090b10]"
            >
              إعادة تحميل الصفحة
            </button>
          </section>
        </main>
      );
    }

    return this.props.children;
  }
}
