import { createFileRoute, Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowRight,
  LayoutDashboard,
  List,
  Plus,
  Server,
  Settings,
  Settings2,
} from "lucide-react";

import type { Environment } from "#src/api/generated/api.schemas";
import {
  EnvironmentStateLine,
  useEnvironmentState,
  useProjectOf,
} from "#src/components/environment-state";
import { QueryState, StaleNotice, TOOL_FAILED } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { HeaderAction, PageHeader, ProductionMark } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { Time } from "#src/components/time";
import { Button, buttonVariants } from "#src/components/ui/button";
import { upOf } from "#src/lib/environment";
import { formatCount } from "#src/lib/format";
import {
  environmentSettingsLink,
  homeLink,
  newEnvironmentLink,
  overviewLink,
  placeOf,
  projectSettingsLink,
  runsLink,
} from "#src/lib/links";
import { cn } from "#src/lib/utils";

export const Route = createFileRoute("/projects/$project/")({
  component: ProjectPage,
});

function ProjectPage() {
  const params = Route.useParams();
  const { projects, project } = useProjectOf(params.project);

  // The heading comes before what loads: it takes the focus after a navigation. The data is tested
  // first: a later read that fails keeps the page, and what is typed in it.
  if (!project) {
    const title = projects.data ? "Projet introuvable" : "Projet";
    return (
      <>
        <PageTitle parts={[title]} />
        <PageHeader crumbs={[{ label: "Projets", link: homeLink() }, { label: title }]} />
        {/* The column of the loaded page: its heading, which has the focus, stays where it is. */}
        <PageBody>
          <PageHeading>{title}</PageHeading>
          {/* The height of a card while it loads: what comes does not push the page. */}
          <div className={cn(projects.isPending && "min-h-40")}>
            <QueryState
              query={projects}
              loading="Chargement du projet…"
              error="Le projet n'a pas pu se charger."
            >
              {() => (
                <div className="flex flex-col items-start gap-3">
                  <p>Ce projet n'existe pas, ou plus.</p>
                  <Link
                    {...homeLink()}
                    className={buttonVariants({ variant: "outline", size: "sm" })}
                  >
                    <ArrowLeft aria-hidden /> Revenir aux projets
                  </Link>
                </div>
              )}
            </QueryState>
          </div>
        </PageBody>
      </>
    );
  }

  return (
    <>
      <PageTitle parts={[project.name]} />
      <PageHeader
        crumbs={[{ label: "Projets", link: homeLink() }, { label: project.name }]}
        actions={
          <>
            <HeaderAction
              icon={<Plus aria-hidden />}
              label="Nouvel environnement"
              link={newEnvironmentLink(project.slug)}
            />
            <HeaderAction
              icon={<Settings2 aria-hidden />}
              label="Réglages du projet"
              link={projectSettingsLink(project.slug)}
            />
          </>
        }
      />
      <PageBody>
        <PageHeading>{project.name}</PageHeading>
        <StaleNotice query={projects} why={TOOL_FAILED}>
          Le projet n'a pas pu être relu : il est montré tel qu'il était.
        </StaleNotice>
        {project.environments.length === 0 ? (
          <p>
            Ce projet n'a pas encore d'environnement.{" "}
            <Link {...newEnvironmentLink(project.slug)} className="underline underline-offset-4">
              Ajoutez celui où il tourne
            </Link>{" "}
            : l'adresse de chaque application, et la clé ADMIN_API_KEY de chaque API.
          </p>
        ) : (
          // Side by side when two fit; one alone fills the row.
          <ul className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] items-start gap-3">
            {project.environments.map((environment) => (
              <EnvironmentCard key={environment.id} project={project} environment={environment} />
            ))}
          </ul>
        )}
      </PageBody>
    </>
  );
}

function EnvironmentCard({
  project,
  environment,
}: {
  project: { id: string; slug: string };
  environment: Environment;
}) {
  const ids = placeOf(project, environment);
  const state = useEnvironmentState(ids);
  const up = upOf(state);
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Server aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <h2 className="min-w-0 text-base font-semibold">{environment.name}</h2>
        <ProductionMark name={environment.name} />
        {/* An address is one long token: on its own line, it wraps anywhere rather than widening
            the card. */}
        <code className="min-w-0 basis-full font-mono text-xs wrap-anywhere text-muted-foreground">
          {environment.url}
        </code>
      </div>
      {/* Two lines at least, where most answers wrap in a card (and the gap between two lines
          of counts): the card keeps its height as « Vérification… » gives way to the answer. */}
      <EnvironmentStateLine
        state={state.data}
        isError={state.isError}
        className="min-h-[calc(2lh+0.25rem)]"
      />
      {/* One width of labels for every card, that of the longest (10rem at most): their values
          line up from card to card, and keep the rest of a narrow card. Every row from the start,
          « — » until the environment answers up: the card keeps its height. */}
      <dl className="grid grid-cols-[fit-content(10rem)_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Ajouté</dt>
        <dd>
          {/* A date read absolute is wider than a phone of 320 px leaves it: its hour goes under. */}
          <Time value={environment.createdAt} className="whitespace-normal" />
        </dd>
        <dt className="text-muted-foreground">Workflows</dt>
        <dd>{up ? formatCount(up.workflows) : "—"}</dd>
        <dt className="text-muted-foreground">API d'administration</dt>
        <dd>{up ? `révision ${up.revision}` : "—"}</dd>
      </dl>
      {/* Each card has the same actions: their names say which environment they act on. */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          aria-label={`Vue d'ensemble de ${environment.name}`}
          className="max-md:flex-1"
          render={<Link {...overviewLink(ids)} />}
        >
          <LayoutDashboard aria-hidden /> Vue d'ensemble
        </Button>
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          aria-label={`Les runs de ${environment.name}`}
          className="max-md:flex-1"
          render={<Link {...runsLink(ids)} />}
        >
          <List aria-hidden /> Runs <ArrowRight aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          nativeButton={false}
          aria-label={`Réglages de ${environment.name}`}
          className="max-md:flex-1"
          render={<Link {...environmentSettingsLink(ids)} />}
        >
          <Settings aria-hidden /> Réglages
        </Button>
      </div>
    </li>
  );
}
