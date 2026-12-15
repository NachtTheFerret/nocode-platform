import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Clock, Server } from "lucide-react";
import type { ReactNode } from "react";
import { z } from "zod";

import { useReadEnvironmentEngine, useReadEnvironmentTables } from "#src/api/generated/api";
import type { AdminTablesTablesItem, Environment, Project } from "#src/api/generated/api.schemas";
import { DataView, FILTER_OPS } from "#src/components/database/data-view";
import { McdView } from "#src/components/database/mcd-view";
import { usePlace } from "#src/components/environment-state";
import { LoadError, Loading, MissingEnvironment, StaleNotice } from "#src/components/load-state";
import { Engine } from "#src/components/overview/engine";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { environmentCrumbs, PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { lookOf, StateDisc, useEnvironmentHealth } from "#src/components/sidebar-place";
import { PageTabs } from "#src/components/ui/page-tabs";
import { lastUpOf, staleHealth, unverified } from "#src/lib/environment";
import { formatMs } from "#src/lib/format";
import { applicationLink, type EnvironmentPlace } from "#src/lib/links";
import { environmentQuery } from "#src/lib/polling";
import { failureOf, problemOf, retryUnlessEnvironment } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

/** How far the clock of the database may drift from this browser's before the page says so. */
const CLOCK_SKEW_MS = 5000;

const DATABASE_TABS = ["data", "mcd", "engine"] as const;
type DatabaseTab = (typeof DATABASE_TABS)[number];

export const Route = createFileRoute("/projects/$project/environments/$environment/database/")({
  // The tab shown (none: Données), and what the tab Données reads: its table, its page, its sort
  // and its filters, so that a link, a reload or Back lands on the same rows.
  validateSearch: z.object({
    tab: z.enum(DATABASE_TABS).optional().catch(undefined),
    table: z.string().optional().catch(undefined),
    page: z.number().int().min(2).optional().catch(undefined),
    sort: z.string().optional().catch(undefined),
    order: z.enum(["asc", "desc"]).optional().catch(undefined),
    filters: z
      .array(z.object({ column: z.string(), op: z.enum(FILTER_OPS), value: z.string().optional() }))
      .max(20)
      .optional()
      .catch(undefined),
  }),
  component: DatabasePage,
});

type Health = ReturnType<typeof useEnvironmentHealth>;

/**
 * What every tab reads the database by: a check of the environment that found an API up. Before
 * it, while it fails with nothing kept, or with no API up, the tab says so; a later check that
 * fails keeps the tab, and says it above.
 */
function ThroughAnApi({
  health,
  environment,
  children,
}: {
  health: Health;
  environment: Environment;
  children: (up: NonNullable<ReturnType<typeof lastUpOf>>) => ReactNode;
}) {
  if (!health.data) {
    return health.isError ? (
      <LoadError onRetry={health.refetch}>{unverified()}.</LoadError>
    ) : (
      <Loading>Vérification de l'environnement…</Loading>
    );
  }
  const up = lastUpOf(health.data);
  return (
    <>
      <StaleNotice query={health} why={unverified()}>
        {staleHealth()}
      </StaleNotice>
      {up ? (
        children(up)
      ) : (
        <p className="text-sm text-muted-foreground">
          Aucune API ne répond dans {environment.name} : la base ne se lit pas par elles.
        </p>
      )}
    </>
  );
}

/**
 * The tables of the code, as an API of the environment describes them (revision 6), for the tabs
 * Données and MCD: an older project says so, with the revision it serves.
 */
function WithTables({
  ids,
  revision,
  children,
}: {
  ids: EnvironmentPlace;
  revision: number;
  /** The tables, and whether the API of the project writes their rows here. */
  children: (tables: AdminTablesTablesItem[], writes: boolean) => ReactNode;
}) {
  const tables = useReadEnvironmentTables(ids.projectId, ids.environmentId, {
    query: { retry: retryUnlessEnvironment },
  });
  if (!tables.data) {
    if (!tables.isError) {
      return <Loading>Lecture des tables…</Loading>;
    }
    if (problemOf(tables.error) === "outdated") {
      return (
        <p className="text-sm text-muted-foreground">
          Le projet ne donne pas ses tables : il sert la révision {revision} de l'API
          d'administration. Mettez à jour le code de l'outil, dans les réglages du projet, pour
          avoir la révision 6.
        </p>
      );
    }
    return <LoadError onRetry={tables.refetch}>{failureOf(tables.error)}</LoadError>;
  }
  return (
    <>
      <StaleNotice query={tables}>
        Les tables n'ont pas pu être relues : la page les montre telles qu'elles étaient.
      </StaleNotice>
      {children(tables.data.tables, tables.data.writes)}
    </>
  );
}

/**
 * The engine of the environment and the APIs that read the database: its outbox, its late
 * wake-ups, its leases, its workers. Its clock is told only when it is far from this browser's,
 * which the page reads the dates by: the dates of the runs and of the wake-ups would look off by
 * as much.
 */
function EngineTab({
  place,
  project,
  environment,
  health,
}: {
  place: EnvironmentPlace;
  project: Project;
  environment: Environment;
  health: Health;
}) {
  // The data first: the last check that found an API up keeps the engine on the page while a later
  // one fails, which is said above it; the engine reads on by itself.
  const up = lastUpOf(health.data);
  const engine = useReadEnvironmentEngine(place.projectId, place.environmentId, {
    query: { ...environmentQuery, enabled: up !== undefined && up.revision >= 1 },
  });
  const apis = project.applications.filter(
    (application) =>
      application.type === "api" &&
      environment.deployments.some((deployment) => deployment.applicationId === application.id),
  );
  // The clock of the database beside this browser's, which stamps `dataUpdatedAt`, when the engine
  // answered: told past 5 s only.
  const now = engine.data?.now;
  const offset =
    now !== null && now !== undefined ? Date.parse(now) - engine.dataUpdatedAt : undefined;
  const skewed = offset !== undefined && Math.abs(offset) > CLOCK_SKEW_MS;
  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="read-by" className="flex flex-col gap-2">
        <h2 id="read-by" className="text-base font-semibold">
          Lue par
        </h2>
        {apis.length === 0 ? (
          <p className="text-sm text-muted-foreground">Aucune API n'est déployée ici.</p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {apis.map((application) => {
              const look = lookOf(
                true,
                health.data?.applications.find((item) => item.applicationId === application.id),
                health.isError,
              );
              return (
                <li key={application.id}>
                  <Link
                    {...applicationLink(place, application.slug)}
                    className="hit-area inline-flex items-center gap-2 rounded-md border bg-card px-3 py-1.5 text-sm hover:bg-row-hover"
                  >
                    <span aria-hidden className="relative flex">
                      <Server className={cn("size-4", look.tone)} />
                      <StateDisc disc={look.disc} />
                    </span>
                    {application.name}
                    <span className="sr-only">: {look.short}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <ThroughAnApi health={health} environment={environment}>
        {(reader) => (
          <>
            {skewed && (
              <p className="flex items-start gap-2 text-sm text-status-waiting">
                <Clock aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span>
                  L'horloge de la base {offset > 0 ? "avance" : "retarde"} de{" "}
                  {formatMs(Math.abs(offset))} sur celle de ce navigateur : les dates des runs et
                  des réveils peuvent sembler décalées d'autant.
                </span>
              </p>
            )}
            <Engine ids={place} revision={reader.revision} />
          </>
        )}
      </ThroughAnApi>
    </div>
  );
}

/**
 * The database of an environment, which its APIs share, in three tabs: its data, the rows of each
 * table of the code; its MCD, those tables and their relations drawn; its engine, and the APIs
 * that read it.
 */
function DatabasePage() {
  const params = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { projects, project, environment, missing, place } = usePlace(
    params.project,
    params.environment,
  );
  const ids: EnvironmentPlace = place ?? { ...params, projectId: "", environmentId: "" };
  const crumbs = environmentCrumbs(
    ids,
    { project: project?.name, environment: environment?.name, missing },
    { label: "Base de données" },
  );
  const health = useEnvironmentHealth(place);

  if (!project || !environment || !place) {
    const title = missing ? "Environnement introuvable" : "Base de données";
    return (
      <>
        <PageTitle parts={[title, project?.name]} />
        <PageHeader crumbs={crumbs} />
        <MissingEnvironment
          query={projects}
          heading={title}
          error="La base n'a pas pu se charger."
        />
      </>
    );
  }

  const tab: DatabaseTab = search.tab ?? "data";
  const tables = (
    content: (tables: AdminTablesTablesItem[], writes: boolean, revision: number) => ReactNode,
  ) => (
    <ThroughAnApi health={health} environment={environment}>
      {(up) => (
        <WithTables ids={place} revision={up.revision}>
          {(described, writes) => content(described, writes, up.revision)}
        </WithTables>
      )}
    </ThroughAnApi>
  );
  return (
    <>
      <PageTitle parts={["Base de données", environment.name, project.name]} />
      <PageHeader crumbs={crumbs} environment={environment} />
      <PageBody className="gap-4">
        <PageHeading>Base de données</PageHeading>
        <PageTabs
          label="Parties de la base de données"
          value={tab}
          onChange={(next) =>
            void navigate({
              // Another tab keeps what Données reads: back to it, the same rows.
              search: (previous) => ({ ...previous, tab: next === "data" ? undefined : next }),
              replace: true,
            })
          }
          tabs={[
            {
              value: "data",
              label: "Données",
              content: tables((described, writes, revision) => (
                <DataView
                  ids={place}
                  revision={revision}
                  project={project.slug}
                  branch={environment.branch ?? undefined}
                  environment={environment.name}
                  tables={described}
                  writes={writes}
                  isProtected={environment.protected}
                  search={search}
                  onSearch={(next) =>
                    void navigate({ search: { ...next, tab: undefined }, replace: true })
                  }
                />
              )),
            },
            {
              value: "mcd",
              label: "MCD",
              content: tables((described) => (
                <McdView
                  tables={described}
                  project={project.slug}
                  branch={environment.branch ?? undefined}
                />
              )),
            },
            {
              value: "engine",
              label: "Moteur",
              content: (
                <EngineTab
                  place={place}
                  project={project}
                  environment={environment}
                  health={health}
                />
              ),
            },
          ]}
        />
      </PageBody>
    </>
  );
}
