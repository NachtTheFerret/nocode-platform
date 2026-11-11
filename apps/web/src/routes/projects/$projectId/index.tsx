import { newEnvironmentSchema } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, LayoutDashboard, List, Server } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import {
  addEnvironment,
  deleteEnvironment,
  getListProjectsQueryKey,
  useListProjects,
} from "#src/api/generated/api";
import type { Environment, Projects } from "#src/api/generated/api.schemas";
import { EnvironmentStateLine, useEnvironmentState } from "#src/components/environment-state";
import { useAppForm } from "#src/components/form";
import { QueryState, StaleNotice, TOOL_FAILED } from "#src/components/load-state";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader, ProductionMark } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { Time } from "#src/components/time";
import { Button, buttonVariants } from "#src/components/ui/button";
import { upOf } from "#src/lib/environment";
import { handOffFocus, pageHeading } from "#src/lib/focus";
import { formatCount } from "#src/lib/format";
import { homeLink, overviewLink, runsLink } from "#src/lib/links";
import { cn } from "#src/lib/utils";

export const Route = createFileRoute("/projects/$projectId/")({
  component: ProjectPage,
});

function ProjectPage() {
  const { projectId } = Route.useParams();
  const projects = useListProjects();
  const project = projects.data?.projects.find((candidate) => candidate.id === projectId);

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
      <PageHeader crumbs={[{ label: "Projets", link: homeLink() }, { label: project.name }]} />
      <PageBody>
        <PageHeading>{project.name}</PageHeading>
        <StaleNotice query={projects} why={TOOL_FAILED}>
          Le projet n'a pas pu être relu : il est montré tel qu'il était.
        </StaleNotice>
        {/* The cards and the form start at the same height, side by side when the page is wide
            enough for both, the form under the cards otherwise. */}
        <div className="grid grid-cols-1 items-start gap-6 @5xl/page:grid-cols-[minmax(0,1fr)_22rem]">
          {project.environments.length === 0 ? (
            <p>
              Ce projet n'a pas encore d'environnement. Ajoutez celui où il tourne : son adresse, et
              la clé ADMIN_API_KEY du .env de son API.
            </p>
          ) : (
            // Side by side when two fit; one alone fills the row. Each card as tall as it is: the
            // confirmation of a removal grows its own card, never the one beside it.
            <ul className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] items-start gap-3">
              {project.environments.map((environment) => (
                <EnvironmentCard
                  key={environment.id}
                  projectId={projectId}
                  environment={environment}
                />
              ))}
            </ul>
          )}
          <NewEnvironment projectId={projectId} />
        </div>
      </PageBody>
    </>
  );
}

function EnvironmentCard({
  projectId,
  environment,
}: {
  projectId: string;
  environment: Environment;
}) {
  const state = useEnvironmentState(projectId, environment.id);
  const ids = { projectId, environmentId: environment.id };
  const up = upOf(state);
  const card = useRef<HTMLLIElement>(null);
  // Removed with the focus in it (« Retirer X »): the heading of the page takes it, never the
  // document, where a keyboard would start again from the top.
  useLayoutEffect(() => {
    const element = card.current;
    return () => {
      if (element) {
        handOffFocus(element, pageHeading);
      }
    };
  }, []);
  return (
    <li ref={card} className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4">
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
        <RemoveEnvironment projectId={projectId} environment={environment} />
      </div>
    </li>
  );
}

function NewEnvironment({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const form = useAppForm({
    defaultValues: { name: "", url: "", key: "" },
    validators: { onSubmit: newEnvironmentSchema },
    onSubmit: async ({ value, formApi }) => {
      // The form checks the values, the schema gives them as sent: trimmed, the address cleaned.
      const sent = newEnvironmentSchema.parse(value);
      const environment = await addEnvironment(projectId, sent).catch((error: unknown) => {
        if ((error as { status?: number }).status === 409) {
          throw Object.assign(new Error("Ce projet a déjà un environnement de ce nom."), {
            status: 409,
          });
        }
        throw error;
      });
      // Its page reads it from the list: in it at once, from the answer, even when reading the
      // list again fails (the page would say it does not exist), and without waiting for it.
      queryClient.setQueryData<Projects>(
        getListProjectsQueryKey(),
        (list) =>
          list && {
            projects: list.projects.map((project) =>
              project.id === projectId
                ? { ...project, environments: [...project.environments, environment] }
                : project,
            ),
          },
      );
      void queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
      formApi.reset();
      await navigate(overviewLink({ projectId, environmentId: environment.id }));
    },
  });
  return (
    // Three short fields: under the cards, the form keeps the width of one.
    <section className="w-full max-w-md space-y-3 rounded-xl border bg-card p-4 @5xl/page:max-w-none">
      <h2 className="text-base font-semibold">Ajouter un environnement</h2>
      <form.AppForm>
        <form.Form>
          <form.AppField name="name">
            {(field) => (
              <field.TextField label="Nom" description="Local, Production…" autoComplete="off" />
            )}
          </form.AppField>
          <form.AppField name="url">
            {(field) => (
              <field.TextField
                label="Adresse de l'API"
                description="Celle d'une des API du projet, comme http://localhost:3000"
                inputMode="url"
                autoComplete="off"
              />
            )}
          </form.AppField>
          <form.AppField name="key">
            {(field) => (
              <field.TextField
                label="Clé d'administration"
                description="ADMIN_API_KEY, dans le .env de cette API. L'outil la garde chiffrée."
                type="password"
                autoComplete="off"
              />
            )}
          </form.AppField>
          <form.SubmitButton>Ajouter</form.SubmitButton>
        </form.Form>
      </form.AppForm>
    </section>
  );
}

/**
 * Two clicks: the first asks, the second removes. The focus follows: on the confirmation when it
 * asks, back on « Retirer… » when the viewer keeps it; the card that goes gives it to the heading.
 */
function RemoveEnvironment({
  projectId,
  environment,
}: {
  projectId: string;
  environment: Environment;
}) {
  const queryClient = useQueryClient();
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // The button that replaces the one clicked takes the focus, which would fall to the document.
  const ask = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  useLayoutEffect(() => {
    if (moved.current) {
      moved.current = false;
      (asked ? confirm : ask).current?.focus();
    }
  }, [asked]);
  const answer = (next: boolean) => {
    moved.current = true;
    setFailed(false);
    setAsked(next);
  };

  return (
    <>
      <Button
        ref={ask}
        variant="ghost"
        size="sm"
        // While it asks, its place stays, unseen: on a phone, the buttons that share its line keep
        // their width.
        className={cn("ml-auto", asked && "invisible")}
        aria-label={`Retirer l'environnement ${environment.name}…`}
        onClick={() => answer(true)}
      >
        Retirer…
      </Button>
      {/* It comes in under where « Retirer… » was, with a short fade; the card grows at once. */}
      {asked && (
        <div className="flex w-full origin-right animate-settle flex-wrap items-center gap-2 rounded-lg border border-destructive/30 p-3 text-sm">
          <p className="w-full text-muted-foreground">
            L'outil oublie son adresse et sa clé ; le projet n'est pas touché.
          </p>
          <Button
            ref={confirm}
            variant="destructive"
            size="sm"
            disabled={busy}
            className="max-md:flex-1"
            onClick={async () => {
              setBusy(true);
              setFailed(false);
              try {
                // Already gone (another tab, or a removal whose re-read failed): removed all the same.
                await deleteEnvironment(projectId, environment.id).catch((error: unknown) => {
                  if ((error as { status?: number }).status !== 404) {
                    throw error;
                  }
                });
                // Out of the page at once, even when reading the list again fails.
                queryClient.setQueryData<Projects>(
                  getListProjectsQueryKey(),
                  (list) =>
                    list && {
                      projects: list.projects.map((project) =>
                        project.id === projectId
                          ? {
                              ...project,
                              environments: project.environments.filter(
                                (candidate) => candidate.id !== environment.id,
                              ),
                            }
                          : project,
                      ),
                    },
                );
                void queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
              } catch {
                setFailed(true);
              } finally {
                setBusy(false);
              }
            }}
          >
            Retirer {environment.name}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="max-md:flex-1"
            aria-label={`Garder l'environnement ${environment.name}`}
            onClick={() => answer(false)}
          >
            Garder
          </Button>
          {failed && (
            <p role="alert" className="w-full text-destructive">
              L'environnement n'a pas pu être retiré : réessayez.
            </p>
          )}
        </div>
      )}
    </>
  );
}
