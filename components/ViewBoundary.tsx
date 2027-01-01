import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  /** The view as the user knows it ("Board") */
  name: string;
  /** Small parts (banner, header slot) vanish instead of showing a notice */
  silent?: boolean;
  children: ReactNode;
}

/**
 * One per view: an error while rendering stops that view only. The agents, their terminals and the
 * other views keep running; the view says what happened and opens again on a click.
 */
export class ViewBoundary extends Component<Props, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(`[${this.props.name}] stopped because of an error:`, error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.silent) return null;
    return (
      <div
        data-view-failed={this.props.name}
        className="flex h-full w-full flex-1 flex-col items-center justify-center gap-3 bg-gray-900 p-6 text-sm text-gray-400"
      >
        <div role="alert" className="max-w-prose text-center">
          <p className="text-red-300">{this.props.name} stopped because of an error.</p>
          <p className="mt-1 break-words">{error.message}</p>
          <p className="mt-1">Everything else keeps running.</p>
        </div>
        <button
          type="button"
          onClick={() => this.setState({ error: null })}
          className="rounded border border-gray-600 px-3 py-1 text-gray-200 hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-400"
        >
          Open again
        </button>
      </div>
    );
  }
}
