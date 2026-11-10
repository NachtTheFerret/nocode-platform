import { Link, useRouter } from "@tanstack/react-router";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { Button } from "#src/components/ui/button";

/** Shown instead of data the API could not provide: never as if there were no data. */
export function LoadError({ children, onRetry }: { children: ReactNode; onRetry: () => unknown }) {
  // The retries of a query may take seconds: the button says it is on it.
  const [busy, setBusy] = useState(false);
  const alert = useRef<HTMLDivElement>(null);
  // Replaced by what loaded, with the focus in it: the heading of its section, or of the page,
  // takes the focus, which would fall to the document.
  useLayoutEffect(() => {
    const element = alert.current;
    return () => {
      if (element?.contains(document.activeElement)) {
        // Its heading may come with what loaded, after this commit.
        const region = element.closest("section, main");
        queueMicrotask(() => region?.querySelector<HTMLElement>("h1, h2")?.focus());
      }
    };
  }, []);
  return (
    <div
      ref={alert}
      role="alert"
      className="flex flex-col items-start gap-3 rounded-lg border border-destructive/30 p-4"
    >
      <p>{children}</p>
      <Button
        variant="outline"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void Promise.resolve(onRetry()).finally(() => setBusy(false));
        }}
      >
        {busy ? "Nouvel essai…" : "Réessayer"}
      </Button>
    </div>
  );
}

/** In place of a page that fails as it loads or renders: the default of the router. */
export function RouteError() {
  const router = useRouter();
  return (
    <LoadError onRetry={() => router.invalidate()}>Cette page n'a pas pu se charger.</LoadError>
  );
}

/** An address that names no page: an old link, a typo. */
export function NotFound() {
  return (
    <>
      <title>Page introuvable</title>
      <h1 tabIndex={-1}>Page introuvable</h1>
      <p>
        Il n'y a pas de page ici.{" "}
        <Link to="/" className="underline underline-offset-4">
          Revenir à l'accueil
        </Link>
      </p>
    </>
  );
}

/** While data loads. */
export function Loading({ children = "Chargement…" }: { children?: ReactNode }) {
  return (
    <p role="status" className="text-muted-foreground">
      {children}
    </p>
  );
}
