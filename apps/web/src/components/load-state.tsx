import { Link, type LinkProps, useRouter } from "@tanstack/react-router";
import {
  ArrowLeft,
  CircleX,
  type LucideIcon,
  SearchX,
  ServerCrash,
  TriangleAlert,
} from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import { PageBody, PageTitle, type PageWidth } from "#src/components/page-frame";
import { PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { Button, buttonVariants } from "#src/components/ui/button";
import { i18n } from "#src/i18n/i18n";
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
  const { t } = useTranslation(["shell", "common"]);
  const alert = useHandOff();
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
            <Trans
              t={t}
              i18nKey="common:technicalDetail"
              values={{ detail }}
              components={{ code: <code className="font-mono wrap-anywhere" /> }}
            />
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <RetryButton onRetry={onRetry} />
        {actions}
      </div>
    </div>
  );
}

/**
 * Replaced by what loaded, with the focus in it: the heading of its section, of the side pane or
 * of the page takes the focus, which would fall to the document.
 */
function useHandOff() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    return () => {
      if (element) {
        // Its heading may come with what loaded, after this commit.
        const region = element.closest("section, aside, main");
        handOffFocus(element, () => region?.querySelector<HTMLElement>("h1, h2"));
      }
    };
  }, []);
  return ref;
}

/** `primary` where it is the one way on: the action of a page that failed. */
function RetryButton({ onRetry, primary = false }: { onRetry: () => unknown; primary?: boolean }) {
  const { t } = useTranslation(["shell", "common"]);
  // The retries of a query may take seconds: the button says it is on it.
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant={primary ? "default" : "outline"}
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void Promise.resolve(onRetry()).finally(() => setBusy(false));
      }}
    >
      {busy ? t("common:actions.retrying") : t("common:actions.retry")}
    </Button>
  );
}

/**
 * Why a whole page or pane has nothing else to show, in the middle of it: its icon large, then its
 * heading, what it is, and the ways out. It reads at once as the state of the page (a page, a
 * project, a file not there; a server that does not answer), not as a line of it.
 */
export function StateBlock({
  icon: Icon,
  tone = "muted",
  heading,
  children,
  actions,
  className,
}: {
  icon: LucideIcon;
  /** `failed` for what went wrong: the colour of a failure. */
  tone?: "muted" | "failed";
  /** The heading of the page (a `PageHeading`), or none in a pane. */
  heading?: ReactNode;
  /** What it is, in a sentence or two. */
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-state-block=""
      className={cn("flex flex-col items-center gap-4 text-center text-balance", className)}
    >
      <span
        className={cn(
          "flex size-14 shrink-0 items-center justify-center rounded-2xl",
          tone === "failed"
            ? "bg-destructive/10 text-status-failed"
            : "bg-muted text-muted-foreground",
        )}
      >
        <Icon aria-hidden className="size-7" />
      </span>
      {(heading !== undefined || children !== undefined) && (
        <div className="flex max-w-md flex-col items-center gap-2">
          {heading}
          {children !== undefined && (
            <div className="flex flex-col items-center gap-2 text-muted-foreground">{children}</div>
          )}
        </div>
      )}
      {actions !== undefined && (
        <div className="flex flex-wrap items-center justify-center gap-2">{actions}</div>
      )}
    </div>
  );
}

/**
 * In place of the body of a page that has nothing to show but why (`StateBlock`): centred in the
 * page under its header, in the column of a page to read.
 */
export function PageState(props: Parameters<typeof StateBlock>[0]) {
  return (
    <PageBody
      width="narrow"
      className="min-h-[calc(100dvh-var(--header-h)-var(--safe-bottom))] justify-center"
    >
      <StateBlock {...props} />
    </PageBody>
  );
}

/**
 * In place of the body of a page whose data could not be read at all: `LoadError`, the whole page
 * given to it (`PageState`), its words in the colour of a failure, with a retry.
 */
export function PageLoadError({
  heading,
  children,
  detail,
  actions,
  onRetry,
  icon = ServerCrash,
}: {
  /** The heading of the page, as it was while it loaded. */
  heading?: ReactNode;
  children: ReactNode;
  /** The message of the API, as it gave it. */
  detail?: ReactNode;
  actions?: ReactNode;
  onRetry: () => unknown;
  /** A server that did not answer, by default. */
  icon?: LucideIcon;
}) {
  const { t } = useTranslation(["shell", "common"]);
  const alert = useHandOff();
  return (
    <PageState icon={icon} tone="failed" heading={heading}>
      <div ref={alert} role="alert" className="flex flex-col items-center gap-3">
        <p className="font-medium text-status-failed">{children}</p>
        {detail !== undefined && detail !== "" && (
          <p className="text-xs">
            <Trans
              t={t}
              i18nKey="common:technicalDetail"
              values={{ detail }}
              components={{ code: <code className="font-mono wrap-anywhere" /> }}
            />
          </p>
        )}
        <div className="flex flex-wrap items-center justify-center gap-2">
          <RetryButton primary onRetry={onRetry} />
          {actions}
        </div>
      </div>
    </PageState>
  );
}

/** The way back from a page whose place is not there: its one action, a button, not a word. */
export function BackLink({ children, ...link }: LinkProps & { children: ReactNode }) {
  return (
    <Link {...link} className={buttonVariants()}>
      <ArrowLeft aria-hidden /> {children}
    </Link>
  );
}

/**
 * While data loads. Invisible for a quarter of a second, then it fades in: a fast read never
 * flashes it. It is in the page from the start, for a screen reader.
 */
export function Loading({ children }: { children?: ReactNode }) {
  const { t } = useTranslation(["shell", "common"]);
  return (
    <p role="status" className="animate-appear text-muted-foreground">
      {children ?? t("common:loading.default")}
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
 * The body of a page of a project until the project is known: its heading over a loading line,
 * or, the whole page given to it, that the project is not there, or that the projects could not be
 * read. `heading` for a page whose heading does not come with the project.
 */
export function MissingProject({
  query,
  heading,
  width,
}: {
  query: QueryLike<unknown>;
  heading?: string;
  width?: PageWidth;
}) {
  const { t } = useTranslation(["shell", "common"]);
  if (query.data !== undefined) {
    return (
      <PageState
        icon={SearchX}
        heading={<PageHeading>{t("common:missing.project")}</PageHeading>}
        actions={<BackLink {...homeLink()}>{t("common:actions.backToProjects")}</BackLink>}
      >
        <p>{t("common:missing.projectHint")}</p>
      </PageState>
    );
  }
  if (query.isPending) {
    return (
      <PageBody width={width}>
        {heading !== undefined && <PageHeading>{heading}</PageHeading>}
        <Loading>{t("common:loading.project")}</Loading>
      </PageBody>
    );
  }
  return (
    <PageLoadError
      heading={<PageHeading>{heading ?? t("common:words.project")}</PageHeading>}
      onRetry={query.refetch}
    >
      {t("common:failed.project")}
    </PageLoadError>
  );
}

/**
 * The body of a page of an environment until the environment is known: its heading over a loading
 * line, or, the whole page given to it, that the environment is not there, or that the projects
 * could not be read.
 */
export function MissingEnvironment({
  query,
  heading,
  headingClassName,
  width,
  loading,
  error,
}: {
  query: QueryLike<unknown>;
  /** The heading of the page, as it will be once it is known: « Runs ». */
  heading: ReactNode;
  /** The look of the heading to come: nothing jumps when it comes. */
  headingClassName?: string;
  width?: PageWidth;
  /** « Chargement des runs… ». */
  loading?: ReactNode;
  /** What a failure says, of the page: « Les runs n'ont pas pu se charger. ». */
  error?: ReactNode;
}) {
  const { t } = useTranslation(["shell", "common"]);
  if (query.data !== undefined) {
    return (
      <PageState
        icon={SearchX}
        heading={<PageHeading>{t("common:missing.environment")}</PageHeading>}
        actions={<BackLink {...homeLink()}>{t("common:actions.backToProjects")}</BackLink>}
      >
        <p>{t("common:missing.environmentHint")}</p>
      </PageState>
    );
  }
  const title = <PageHeading className={headingClassName}>{heading}</PageHeading>;
  if (query.isPending) {
    return (
      <PageBody width={width}>
        {title}
        <Loading>{loading}</Loading>
      </PageBody>
    );
  }
  return (
    <PageLoadError heading={title} onRetry={query.refetch}>
      {error ?? t("common:failed.environment")}
    </PageLoadError>
  );
}

/**
 * Why the tool's own data (its projects) could not be read: its server, not an environment. One
 * sentence for an error and for no answer: behind its proxy, an API that is down answers a 502.
 */
export function toolFailed() {
  return i18n.t("common:failed.server");
}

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
  const { t } = useTranslation(["shell", "common"]);
  const router = useRouter();
  return (
    <>
      <PageTitle parts={[t("common:words.error")]} />
      <PageHeader crumbs={[{ label: t("common:words.error") }]} />
      <PageLoadError
        icon={CircleX}
        heading={<PageHeading>{t("common:words.error")}</PageHeading>}
        onRetry={() => router.invalidate()}
      >
        {t("common:failed.page")}
      </PageLoadError>
    </>
  );
}

/** An address that names no page: an old link, a typo. */
export function NotFound() {
  const { t } = useTranslation(["shell", "common"]);
  return (
    <>
      <PageTitle parts={[t("common:missing.page")]} />
      <PageHeader crumbs={[{ label: t("common:missing.page") }]} />
      <PageState
        icon={SearchX}
        heading={<PageHeading>{t("common:missing.page")}</PageHeading>}
        actions={<BackLink to="/">{t("common:actions.backHome")}</BackLink>}
      >
        <p>{t("common:missing.pageHint")}</p>
      </PageState>
    </>
  );
}

/** While the code or the data of a page loads, past a second: never a blank page. */
export function PendingPage() {
  const { t } = useTranslation(["shell", "common"]);
  return (
    <>
      <PageHeader crumbs={[{ label: t("common:loading.default") }]} />
      <PageBody>
        <Loading />
      </PageBody>
    </>
  );
}
