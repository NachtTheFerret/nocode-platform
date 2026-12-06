import { Link, useRouter } from "@tanstack/react-router";
import { ArrowLeft, CircleX, TriangleAlert } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { Button, buttonVariants } from "#src/components/ui/button";
import { sentenceLink } from "#src/components/ui/text-link";
import { handOffFocus } from "#src/lib/focus";
import { homeLink } from "#src/lib/links";
import { failureOf } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

// What a page or a panel shows instead of its data, in one way everywhere: loading, failed, not
// there, or shown as it was when a later read failed. The data is always tested first.

/**
 * Shown instead of data the API could not provide: never as if there were no data. One panel for
 * every failure: what failed, in French, the technical detail under it when there is one (the
 * message of the API, in its words), and what to do: try again, and `actions`.
 */
export function LoadError({
  children,
  detail,
  actions,
  onRetry,
}: {
  children: ReactNode;
  /** The message of the API, as it gave it. */
  detail?: ReactNode;
  /** Other ways out, after « Réessayer »: the page where it can be mended. */
  actions?: ReactNode;
  onRetry: () => unknown;
}) {
  // The retries of a query may take seconds: the button says it is on it.
  const [busy, setBusy] = useState(false);
  const alert = useRef<HTMLDivElement>(null);
  // Replaced by what loaded, with the focus in it: the heading of its section, of the side pane or
  // of the page takes the focus, which would fall to the document.
  useLayoutEffect(() => {
    const element = alert.current;
    return () => {
      if (element) {
        // Its heading may come with what loaded, after this commit.
        const region = element.closest("section, aside, main");
        handOffFocus(element, () => region?.querySelector<HTMLElement>("h1, h2"));
      }
    };
  }, []);
  return (
    <div
      ref={alert}
      role="alert"
      className="flex flex-col items-start gap-3 rounded-lg border border-destructive/30 p-4"
    >
      <div className="space-y-1">
        <p className="flex items-start gap-2 font-medium text-status-failed">
          <CircleX aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{children}</span>
        </p>
        {detail !== undefined && detail !== "" && (
          <p className="pl-6 text-xs text-muted-foreground">
            Détail technique : <code className="font-mono wrap-anywhere">{detail}</code>
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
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
        {actions}
      </div>
    </div>
  );
}

/**
 * While data loads. Invisible for a quarter of a second, then it fades in: a fast read never
 * flashes it. It is in the page from the start, for a screen reader.
 */
export function Loading({ children = "Chargement…" }: { children?: ReactNode }) {
  return (
    <p role="status" className="animate-appear text-muted-foreground">
      {children}
    </p>
  );
}

/** What is not there, and will not be on a retry: a run the environment does not have. */
export function Missing({ children }: { children: ReactNode }) {
  return <p>{children}</p>;
}

/** What a query gives, as far as these blocks need it. */
export interface QueryLike<T, E = unknown> {
  data: T | undefined;
  isPending: boolean;
  error: E;
  refetch: () => unknown;
}

/**
 * A query's data, or why there is none: loading, not there (`missing` says it, for a failure a
 * retry cannot mend), or failed, with a retry. The data first: a later read that fails keeps what
 * was shown (say it with `StaleNotice`).
 */
export function QueryState<T, E = unknown>({
  query,
  loading,
  error,
  missing,
  children,
}: {
  query: QueryLike<T, E>;
  /** « Chargement des runs… ». */
  loading?: ReactNode;
  /** What a failure says: the problem of the environment by default. */
  error?: ReactNode;
  /** What a failure that a retry cannot mend says (a 404), or undefined for the others. */
  missing?: (error: NoInfer<E>) => ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (query.data !== undefined) {
    return children(query.data);
  }
  if (query.isPending) {
    return <Loading>{loading}</Loading>;
  }
  const gone = missing?.(query.error);
  if (gone !== undefined && gone !== null) {
    return <Missing>{gone}</Missing>;
  }
  return <LoadError onRetry={query.refetch}>{error ?? failureOf(query.error)}</LoadError>;
}

/**
 * In place of what a page shows of its project, while the projects load, when they failed, or
 * once they are read without it: then that it is not there, and the way back to the projects.
 * `heading` for a page that has no heading of its own until the project is known.
 */
export function MissingProject({
  query,
  heading,
}: {
  query: QueryLike<unknown>;
  heading?: string;
}) {
  return (
    <QueryState
      query={query}
      loading="Chargement du projet…"
      error="Le projet n'a pas pu se charger."
    >
      {() => (
        <div className="flex flex-col items-start gap-3">
          {heading !== undefined && <PageHeading>{heading}</PageHeading>}
          <p>Ce projet n'existe pas, ou plus.</p>
          <Link {...homeLink()} className={buttonVariants({ variant: "outline", size: "sm" })}>
            <ArrowLeft aria-hidden /> Revenir aux projets
          </Link>
        </div>
      )}
    </QueryState>
  );
}

/**
 * In place of what a page shows of its environment, while the projects load, when they failed, or
 * once they are read without it: then that it is not there, and the way back to the projects.
 */
export function MissingEnvironment({
  query,
  loading = "Chargement…",
  error = "L'environnement n'a pas pu se charger.",
}: {
  query: QueryLike<unknown>;
  /** « Chargement des runs… ». */
  loading?: ReactNode;
  /** What a failure says, of the page: « Les runs n'ont pas pu se charger. ». */
  error?: ReactNode;
}) {
  return (
    <QueryState query={query} loading={loading} error={error}>
      {() => (
        <p>
          Cet environnement n'existe pas, ou plus.{" "}
          <Link {...homeLink()} className={sentenceLink}>
            Revenir aux projets
          </Link>
        </p>
      )}
    </QueryState>
  );
}

/**
 * Why the tool's own data (its projects) could not be read: its server, not an environment. One
 * sentence for an error and for no answer: behind its proxy, an API that is down answers a 502.
 */
export const TOOL_FAILED = "Le serveur de l'outil a renvoyé une erreur, ou n'a pas répondu.";

/**
 * Data that could not be read again, kept on the page: said one way everywhere, with why. Nothing
 * while the last read went well, or before there is data (`QueryState` says that).
 */
export function StaleNotice({
  query,
  children,
  why: given,
  className,
}: {
  query: { data: unknown; isError: boolean; error: unknown };
  /** What is kept, in a sentence: « Le run n'a pas pu être relu : il est montré tel qu'il était. » */
  children: ReactNode;
  /** Why, in French: the problem of the environment read by default. */
  why?: string;
  className?: string;
}) {
  if (!query.isError || query.data === undefined) {
    return null;
  }
  const why = given ?? failureOf(query.error);
  return (
    <p
      role="status"
      className={cn("flex items-start gap-2 text-sm text-status-waiting", className)}
    >
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>
        {children}{" "}
        <span className="text-muted-foreground">{why.endsWith(".") ? why : `${why}.`}</span>
      </span>
    </p>
  );
}

/** In place of a page that fails as it loads or renders: the default of the router. */
export function RouteError() {
  const router = useRouter();
  return (
    <>
      <PageTitle parts={["Erreur"]} />
      <PageHeader crumbs={[{ label: "Erreur" }]} />
      <PageBody width="narrow">
        <PageHeading>Erreur</PageHeading>
        <LoadError onRetry={() => router.invalidate()}>Cette page n'a pas pu se charger.</LoadError>
      </PageBody>
    </>
  );
}

/** An address that names no page: an old link, a typo. */
export function NotFound() {
  return (
    <>
      <PageTitle parts={["Page introuvable"]} />
      <PageHeader crumbs={[{ label: "Page introuvable" }]} />
      <PageBody width="narrow">
        <PageHeading>Page introuvable</PageHeading>
        <p>Il n'y a pas de page ici : le lien est peut-être ancien, ou l'adresse mal recopiée.</p>
        {/* A target of its own, not a word of the sentence. */}
        <Link
          to="/"
          className={cn(buttonVariants({ variant: "outline", size: "sm" }), "self-start")}
        >
          <ArrowLeft aria-hidden /> Revenir à l'accueil
        </Link>
      </PageBody>
    </>
  );
}

/** While the code or the data of a page loads, past a second: never a blank page. */
export function PendingPage() {
  return (
    <>
      <PageHeader crumbs={[{ label: "Chargement…" }]} />
      <PageBody>
        <Loading />
      </PageBody>
    </>
  );
}
