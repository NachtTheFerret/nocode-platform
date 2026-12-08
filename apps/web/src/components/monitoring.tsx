import { Link, type LinkProps } from "@tanstack/react-router";
import {
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleX,
  KeyRound,
  Layers,
  LoaderCircle,
  type LucideIcon,
} from "lucide-react";
import { useId } from "react";

import type { Environment, Project } from "#src/api/generated/api.schemas";
import { ProductionMark } from "#src/components/page-header";
import { type Health, useHealths } from "#src/components/project-matrix";
import { textLink } from "#src/components/ui/text-link";
import { accentOf, PLACE_ICON } from "#src/lib/appearance";
import { upOf } from "#src/lib/environment";
import { countOf, formatCount, plural } from "#src/lib/format";
import {
  type EnvironmentSlugs,
  overviewLink,
  placeOf,
  runsLink,
  workflowsLink,
} from "#src/lib/links";
import { PROBLEM_SHORT } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

/** The statuses of a run not finished, as the overview counts them. */
const UNFINISHED = ["pending", "running", "sleeping", "waiting"] as const;

/**
 * How each environment of a project is doing, side by side: its applications that answer, and
 * what its runs did in the last hours. Only what the console reads already; the charts per hour
 * and the failures per workflow wait for lot 4.
 */
export function Monitoring({ project }: { project: Project }) {
  const healths = useHealths(project);
  const id = useId();
  return (
    <>
      <section aria-labelledby={id} className="min-w-0">
        <h2 id={id} className="sr-only">
          Environnements
        </h2>
        {/* Four side by side where they hold, else two, else one: by the width of the page. */}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(15rem,100%),1fr))] gap-3">
          {project.environments.map((environment, index) => (
            <EnvironmentCard
              key={environment.id}
              project={project}
              environment={environment}
              health={healths[index] ?? { data: undefined, failed: false }}
            />
          ))}
        </div>
      </section>
      <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span className="rounded border px-1.5 text-xs">Plus tard</span>
        Les runs par heure, les échecs par workflow et les métriques des applications (temps de
        réponse, mémoire).
      </p>
    </>
  );
}

/** What the applications of an environment answer: in a few words, in a tone, with an icon. */
interface Answer {
  words: string;
  /** Those that do not answer, and why, when some others do. */
  detail: string | null;
  tone: string;
  Icon: LucideIcon;
}

function answerOf(project: Project, health: Health): Answer {
  // A check that failed keeps the data of the one before, which is no longer known to hold.
  if (health.failed) {
    return { words: "Non vérifié", detail: null, tone: "text-status-waiting", Icon: CircleHelp };
  }
  if (!health.data) {
    return {
      words: "Vérification…",
      detail: null,
      tone: "text-muted-foreground",
      Icon: LoaderCircle,
    };
  }
  const applications = health.data.applications;
  if (applications.length === 0) {
    return {
      words: "Aucune application déployée",
      detail: null,
      tone: "text-muted-foreground",
      Icon: CircleDashed,
    };
  }
  const down = applications.filter((application) => application.state !== "up");
  const up = applications.length - down.length;
  const counted = `${up} sur ${applications.length} ${plural(up, "répond", "répondent")}`;
  if (down.length === 0) {
    return { words: counted, detail: null, tone: "text-status-completed", Icon: CircleCheck };
  }
  const problems = new Set(down.map((application) => application.state));
  const refused = problems.size === 1 && problems.has("refused");
  const tone = refused ? "text-status-waiting" : "text-status-failed";
  const Icon = refused ? KeyRound : CircleX;
  const shortOf = (state: string) => PROBLEM_SHORT[state as keyof typeof PROBLEM_SHORT];
  // None answers, all for the same reason: the reason says it all.
  if (up === 0 && problems.size === 1) {
    return { words: shortOf(down[0]!.state), detail: null, tone, Icon };
  }
  const nameOf = (applicationId: string) =>
    project.applications.find((application) => application.id === applicationId)?.name ??
    "Une application";
  const detail = down
    .map(
      (application) =>
        `${nameOf(application.applicationId)} : ${shortOf(application.state).toLowerCase()}`,
    )
    .join(" · ");
  return { words: counted, detail, tone, Icon };
}

/** An environment: its name in its colour, its applications that answer, what its runs did. */
function EnvironmentCard({
  project,
  environment,
  health,
}: {
  project: Project;
  environment: Environment;
  health: Health;
}) {
  const id = useId();
  const place = placeOf(project, environment);
  const answer = answerOf(project, health);
  const EnvironmentIcon = environment.icon ? PLACE_ICON[environment.icon].icon : Layers;
  return (
    <section
      aria-labelledby={id}
      className="flex min-w-0 flex-col rounded-xl border bg-card p-4 text-card-foreground"
    >
      <div className="flex min-w-0 items-center gap-2">
        <EnvironmentIcon
          aria-hidden
          className={cn("size-4 shrink-0", accentOf(environment)?.text ?? "text-muted-foreground")}
        />
        <h3 id={id} title={environment.name} className="min-w-0 truncate text-sm font-semibold">
          {environment.name}
        </h3>
        <ProductionMark name={environment.name} />
        <Link
          {...overviewLink(place)}
          aria-label={`Tableau de bord de ${environment.name}`}
          className={cn("hit-area ml-auto shrink-0 text-xs whitespace-nowrap", textLink)}
        >
          Tableau de bord ›
        </Link>
      </div>
      <p className={cn("mt-2 flex items-center gap-1.5 text-sm", answer.tone)}>
        <answer.Icon aria-hidden className="size-3.5 shrink-0" />
        <span className="text-foreground">{answer.words}</span>
      </p>
      {answer.detail && <p className="mt-0.5 text-xs text-muted-foreground">{answer.detail}</p>}
      <Figures place={place} environment={environment} health={health} />
    </section>
  );
}

/**
 * What the runs of an environment did, as the project counted them: started and failed in the last
 * hours, not finished, late. Each figure above zero leads to what it counts.
 */
function Figures({
  place,
  environment,
  health,
}: {
  place: EnvironmentSlugs;
  environment: Environment;
  health: Health;
}) {
  if (!health.failed && health.data?.environment.state === "none") {
    return (
      <p className="mt-3 text-sm text-muted-foreground">
        Aucune API déployée : pas de runs à compter.
      </p>
    );
  }
  // Only a check that answers now: a failed one keeps figures that no longer hold.
  const up = upOf({ data: health.data, isError: health.failed });
  const recent = up?.recent ?? null;
  const hours = recent?.hours ?? 24;
  const unfinished = up
    ? UNFINISHED.reduce((sum, status) => sum + (up.runs[status] ?? 0), 0)
    : null;
  // Several statuses, or a span back from now, are filters of revision 3 alone: an older project
  // opens on all its runs.
  const filters = (up?.revision ?? 0) >= 3;
  const name = environment.name;
  return (
    // Its text in line with the card's, the hover of a figure in the padding of the card.
    <div className="-mx-2 mt-3 grid grid-cols-2 gap-x-2 gap-y-1">
      <Figure
        label={`Runs, ${hours} h`}
        value={recent?.runs ?? null}
        link={runsLink(place, filters ? { since: `${hours}h` } : {})}
        said={(n) =>
          `${countOf(n, "run")} ${plural(n, "lancé", "lancés")} dans ${name} en ${hours} h`
        }
      />
      <Figure
        label={`Échecs, ${hours} h`}
        value={recent?.failed ?? null}
        tone="text-status-failed"
        link={runsLink(place, { status: "failed" })}
        said={(n) => `${countOf(n, "échec")} dans ${name} en ${hours} h`}
      />
      <Figure
        label="Pas finis"
        value={unfinished}
        link={runsLink(place, filters ? { status: UNFINISHED } : {})}
        said={(n) => `${countOf(n, "run")} pas ${plural(n, "fini", "finis")} dans ${name}`}
      />
      <Figure
        label="En retard"
        value={up?.overdue?.runs ?? null}
        tone="text-status-waiting"
        link={workflowsLink(place, { show: "late" })}
        said={(n) =>
          `${countOf(n, "run")} en retard dans ${name}, dus depuis plus longtemps que le rattrapage ne le permet`
        }
      />
    </div>
  );
}

/** A figure: a link to what it counts above zero, a dash when it cannot be told. */
function Figure({
  label,
  value,
  tone,
  link,
  said,
}: {
  label: string;
  value: number | null;
  tone?: string;
  link: LinkProps;
  /** What it counts, in a sentence: its tooltip. */
  said: (value: number) => string;
}) {
  const body = (
    <>
      <span className="text-xs text-muted-foreground">{label}</span>
      <span
        className={cn(
          "font-mono text-xl font-semibold tabular-nums",
          value ? tone : "text-muted-foreground",
        )}
      >
        {value === null ? "—" : formatCount(value)}
      </span>
    </>
  );
  if (!value) {
    return (
      <div
        title={
          value === null ? "Inconnu : l'environnement ne se lit pas, ou ne le compte pas" : said(0)
        }
        className="flex min-w-0 flex-col gap-0.5 px-2 py-1.5"
      >
        {body}
      </div>
    );
  }
  return (
    <Link
      {...link}
      title={said(value)}
      className="flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 hover:bg-muted"
    >
      {body}
    </Link>
  );
}
