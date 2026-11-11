import { Component, type ComponentType, lazy, type ReactNode, Suspense, useState } from "react";

/**
 * Runs `callback` once the browser is idle; where it cannot say so (Safari has no
 * requestIdleCallback), a second after. Gives what cancels it.
 */
export function whenIdle(callback: () => void) {
  if (typeof requestIdleCallback === "function") {
    const idle = requestIdleCallback(callback);
    return () => cancelIdleCallback(idle);
  }
  const timer = window.setTimeout(callback, 1000);
  return () => window.clearTimeout(timer);
}

/** Renders nothing once what it holds has thrown, and calls `onFailure`. */
class FailureBoundary extends Component<
  { onFailure: () => void; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch() {
    this.props.onFailure();
  }

  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * A component whose code comes after the first page: fetched by `preload` (when the browser is
 * idle), or as it is first rendered. Once its code is there, it renders at once; before, through
 * `lazy`, which suspends on its first render even for code already fetched, and React holds back
 * what a boundary reveals for a moment (300 ms): a dialog asked for would show nothing that long.
 *
 * When its code does not come (the network gone), it renders nothing and calls `onFailure`, whose
 * caller unmounts it: the page around it stays. Mounted again, it tries again: `lazy` keeps a
 * failure for good, so a new one takes its place, once the failure is caught (before, React,
 * rendering again what suspended, would take the new one, and try for ever).
 */
export function deferred<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  let loaded: ComponentType<Props> | undefined;
  let loading: Promise<ComponentType<Props>> | undefined;
  const lazyLoad = () => lazy(() => preload().then((component) => ({ default: component })));
  let Lazy = lazyLoad();
  function preload() {
    loading ??= load().then(
      (component) => {
        loaded = component;
        return component;
      },
      (error: unknown) => {
        loading = undefined;
        throw error;
      },
    );
    return loading;
  }
  /** Chosen as it mounts: one mounted through `lazy` keeps it, never remounted in passing. */
  function Loaded(props: Props) {
    const [Rendered] = useState(() => loaded ?? Lazy);
    return <Rendered {...props} />;
  }
  function Deferred({ onFailure, ...props }: Props & { onFailure: () => void }) {
    return (
      <FailureBoundary
        onFailure={() => {
          Lazy = lazyLoad();
          onFailure();
        }}
      >
        <Suspense fallback={null}>
          <Loaded {...(props as unknown as Props)} />
        </Suspense>
      </FailureBoundary>
    );
  }
  return { preload, Deferred };
}
