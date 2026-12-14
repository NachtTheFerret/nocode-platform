import {
  ArrowRight,
  Ban,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock,
  Hourglass,
  LogIn,
  Search,
  Server,
  Workflow,
  Zap,
} from "lucide-react";
import { createContext, type ReactNode, use, useMemo, useState } from "react";

import { MethodPill } from "#src/components/routes";
import { STATUS_TEXT } from "#src/components/status";
import { Time } from "#src/components/time";
import { Button } from "#src/components/ui/button";
import { Input } from "#src/components/ui/input";
import { Select } from "#src/components/ui/select";
import { countOf, formatCount, ofName, plural } from "#src/lib/format";
import { setFluxFolded, usePreference } from "#src/lib/preferences";
import { PROBLEM_SHORT } from "#src/lib/runs";
import { cn } from "#src/lib/utils";

import {
  type Chain,
  type ChainGroup,
  type ChainLink,
  type ChainNode,
  type ChainStart,
  type FluxChains,
  matchOf,
  startText,
} from "./chains";
import type { FluxRow } from "./graph";

/** What every card and pill of the view reads: what is chosen, pointed at, found. */
interface View {
  selected: string | undefined;
  hovered: string | undefined;
  onHover: (key: string | undefined) => void;
  onSelect: (key: string) => void;
  counts: Map<string, number>;
  /** The workflows and the events the filter finds, outlined. */
  found: { rows: Set<string>; events: Set<string> };
}

const ViewContext = createContext<View | undefined>(undefined);

function useView() {
  const view = use(ViewContext);
  if (!view) {
    throw new Error("A card of the Flux is drawn outside its view.");
  }
  return view;
}

/** The colour of an event, as the legend draws it. */
const EVENT_ICON = "size-3.5 shrink-0 text-amber-600 dark:text-amber-400";

/** The key a group is folded by: its application's id, which a new slug does not change. */
const groupKey = (group: ChainGroup) => `group:${group.application.id}`;

/** « a », « a et b », « a, b et c ». */
function listOf(items: ReactNode[]): ReactNode[] {
  return items.flatMap((item, index) => [
    index === 0 ? null : index === items.length - 1 ? " et " : ", ",
    item,
  ]);
}

/**
 * The Flux as chains (mockup R-flux-chaines): the chains grouped by the API they begin in, each
 * from its trigger to the last event, on a line that scrolls by itself; a filter by name and by
 * application; each chain and each group folded on its own, or all of them at once, as this
 * browser keeps it. A card chooses its workflow, whose drawer the page opens.
 */
export function FluxChainsView({
  model,
  projectId,
  words,
  application,
  selected,
  onWords,
  onApplication,
  onSelect,
}: {
  model: FluxChains;
  /** The project whose folded chains this browser keeps. */
  projectId: string;
  words: string;
  /** The slug of the application whose chains alone are shown. */
  application: string | undefined;
  selected: string | undefined;
  onWords: (words: string) => void;
  onApplication: (slug: string | undefined) => void;
  onSelect: (key: string) => void;
}) {
  const [hovered, setHovered] = useState<string | undefined>();
  const kept = usePreference((preferences) => preferences.fluxFolded[projectId]);
  const folded = useMemo(() => new Set(kept ?? []), [kept]);
  const fold = (key: string, on: boolean) => {
    const next = new Set(folded);
    if (on) {
      next.add(key);
    } else {
      next.delete(key);
    }
    setFluxFolded(projectId, [...next]);
  };
  const allFolded = model.chains.length > 0 && model.chains.every((chain) => folded.has(chain.key));

  const matches = useMemo(
    () =>
      new Map(
        model.chains.flatMap((chain) => {
          const match = matchOf(chain, words);
          return match ? [[chain.key, match] as const] : [];
        }),
      ),
    [model.chains, words],
  );
  const searching = words.trim() !== "";
  const filtering = searching || application !== undefined;
  const shows = (chain: Chain) =>
    (application === undefined || chain.rows.some((row) => row.application.slug === application)) &&
    (!searching || matches.has(chain.key));
  const shown = model.chains.filter(shows);
  const found = useMemo(
    () => ({
      rows: new Set([...matches.values()].flatMap((match) => [...match.rows])),
      events: new Set([...matches.values()].flatMap((match) => [...match.events])),
    }),
    [matches],
  );
  const groups = filtering
    ? model.groups.filter((group) => group.chains.some(shows))
    : model.groups;
  const view: View = {
    selected,
    hovered,
    onHover: setHovered,
    onSelect,
    counts: model.counts,
    found,
  };
  // The one workflow the words name, which the line under the filter says the chains hold.
  const named = searching && found.rows.size === 1 ? [...found.rows][0] : undefined;
  const namedRow = named
    ? shown.flatMap((chain) => chain.rows).find((row) => row.key === named)
    : undefined;

  return (
    <ViewContext value={view}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative flex w-full items-center sm:w-80">
            <span className="sr-only">Filtrer les chaînes</span>
            <Search
              aria-hidden
              className="pointer-events-none absolute left-2.5 size-4 text-muted-foreground"
            />
            <Input
              type="search"
              value={words}
              onChange={(event) => onWords(event.target.value)}
              placeholder="Filtrer par workflow ou événement"
              className="pl-8"
            />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">Application</span>
            <Select
              value={application ?? ""}
              onChange={(event) => onApplication(event.target.value || undefined)}
            >
              <option value="">Toutes</option>
              {model.groups.map((group) => (
                <option key={group.application.id} value={group.application.slug}>
                  {group.application.name}
                </option>
              ))}
            </Select>
          </label>
          {model.chains.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="sm:ml-auto"
              // Every chain folded, a group folded staying so; or everything open again.
              onClick={() =>
                setFluxFolded(
                  projectId,
                  allFolded
                    ? []
                    : [...new Set([...folded, ...model.chains.map((chain) => chain.key)])],
                )
              }
            >
              {allFolded ? (
                <>
                  <ChevronsUpDown aria-hidden /> Tout déplier
                </>
              ) : (
                <>
                  <ChevronsDownUp aria-hidden /> Tout replier
                </>
              )}
            </Button>
          )}
        </div>
        <Legend />
        {filtering && (
          <p role="status" className="text-sm text-muted-foreground">
            {shown.length === 0 ? (
              "Aucune chaîne ne correspond."
            ) : (
              <>
                {shown.length} {plural(shown.length, "chaîne")} sur {model.chains.length}
                {namedRow && (
                  <>
                    {" · "}
                    <span className="font-mono text-foreground">{namedRow.slug}</span> est dans{" "}
                    {shown.length > 1 ? "celles-ci" : "celle-ci"}
                  </>
                )}
                .
              </>
            )}{" "}
            <button
              type="button"
              className="hit-area font-medium text-primary underline-offset-4 hover:underline"
              onClick={() => {
                onWords("");
                onApplication(undefined);
              }}
            >
              Tout afficher
            </button>
          </p>
        )}
        {groups.map((group) => {
          const chains = filtering ? group.chains.filter(shows) : group.chains;
          return (
            <GroupView
              key={group.application.id}
              group={group}
              chains={chains}
              filtering={filtering}
              folded={folded}
              onFold={fold}
            />
          );
        })}
      </div>
    </ViewContext>
  );
}

function Legend() {
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1">
        <Zap aria-hidden className={EVENT_ICON} /> un événement émis lance le workflow suivant
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className="w-5 border-t border-dashed border-muted-foreground" /> une
        attente, ou un événement que personne n'écoute ni n'attend
      </span>
      <span>Un workflow lancé par deux chaînes est dans les deux (×2).</span>
    </p>
  );
}

/** An API, its chains, and where its workflows are when no chain begins in it. */
function GroupView({
  group,
  chains,
  filtering,
  folded,
  onFold,
}: {
  group: ChainGroup;
  /** Its chains the filter keeps. */
  chains: Chain[];
  filtering: boolean;
  folded: Set<string>;
  onFold: (key: string, on: boolean) => void;
}) {
  const key = groupKey(group);
  const closed = folded.has(key);
  const id = `flux-group-${group.application.id}`;
  const total = group.chains.length;
  return (
    <section aria-labelledby={id} className="flex flex-col border-t pt-2">
      <h2 id={id}>
        <button
          type="button"
          aria-expanded={!closed}
          onClick={() => onFold(key, !closed)}
          className="hit-area flex items-center gap-2 rounded-md py-1 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11"
        >
          <ChevronDown
            aria-hidden
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform",
              closed && "-rotate-90",
            )}
          />
          <Server aria-hidden className="size-4 shrink-0 text-status-completed" />
          <span className="text-sm font-semibold">{group.application.name}</span>{" "}
          <span className="text-xs font-normal text-muted-foreground">
            {total === 0
              ? "aucune chaîne ne commence ici"
              : filtering
                ? `${chains.length} ${plural(chains.length, "chaîne")} sur ${total}`
                : countOf(total, "chaîne")}
          </span>
        </button>
      </h2>
      {group.box.unread && group.box.described && (
        <p className="pl-8 text-sm text-muted-foreground">
          {PROBLEM_SHORT[group.box.unread.problem]} : le flux la montre telle qu'elle s'est décrite
          à sa dernière lecture (<Time value={group.box.unread.readAt} />
          ).
        </p>
      )}
      {!closed &&
        (total === 0 ? (
          <Elsewhere group={group} />
        ) : (
          <ul className="flex flex-col">
            {chains.map((chain) => (
              <ChainView
                key={chain.key}
                chain={chain}
                folded={folded.has(chain.key)}
                onFold={(on) => onFold(chain.key, on)}
              />
            ))}
          </ul>
        ))}
    </section>
  );
}

/** Where the workflows of an API that begins no chain are: in the chains of the others. */
function Elsewhere({ group }: { group: ChainGroup }) {
  const { box } = group;
  let text: ReactNode;
  if (!box.described) {
    text = "Ses workflows ne se lisent pas : elle ne les décrit pas, ou ne répond pas.";
  } else if (box.rows.length === 0) {
    text = box.unread
      ? "Elle ne décrivait aucun workflow à sa dernière lecture."
      : "Elle ne décrit aucun workflow.";
  } else {
    const slugs = listOf(
      box.rows.map((row) => (
        <code key={row.key} className="font-mono text-foreground">
          {row.slug}
        </code>
      )),
    );
    const holders = listOf(
      group.holders.map((chain) => (
        <span key={chain.key}>
          <StartLabel start={chain.start} /> {ofName(chain.application.name)}
        </span>
      )),
    );
    const many = box.rows.length > 1;
    text = (
      <>
        {many ? `Ses ${formatCount(box.rows.length)} workflows, ` : "Son workflow, "}
        {slugs}, {many ? "sont" : "est"} dans{" "}
        {group.holders.length > 1 ? "les chaînes " : "la chaîne "}
        {holders}.
      </>
    );
  }
  return <p className="py-2 pl-8 text-sm text-muted-foreground">{text}</p>;
}

/** A chain on its line, or folded: its start, its first workflow, and how much follows. */
function ChainView({
  chain,
  folded,
  onFold,
}: {
  chain: Chain;
  folded: boolean;
  onFold: (on: boolean) => void;
}) {
  const first = chain.nodes[0]?.row;
  const more = chain.rows.length - 1;
  return (
    <li className="flex items-start gap-1 border-b py-2 last:border-b-0">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-expanded={!folded}
        aria-label={`${folded ? "Déplier" : "Replier"} la chaîne ${startText(chain.start)}`}
        onClick={() => onFold(!folded)}
        className={cn("shrink-0", !folded && "mt-6")}
      >
        <ChevronDown
          aria-hidden
          className={cn("text-muted-foreground transition-transform", folded && "-rotate-90")}
        />
      </Button>
      {folded ? (
        <p className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <StartPill start={chain.start} />{" "}
          <ArrowRight aria-hidden className="size-3 text-muted-foreground" />{" "}
          {first && <span className="font-mono text-[0.8rem] font-semibold">{first.slug}</span>}{" "}
          {more > 0 && (
            <span className="text-muted-foreground">
              puis {countOf(more, "workflow")}
              {chain.emitted.length > 0 && `, ${countOf(chain.emitted.length, "événement")}`}
            </span>
          )}
        </p>
      ) : (
        // Its own scroll: a long chain never widens the page. Room above for « dans … ».
        <div className="relative min-w-0 flex-1 overflow-x-auto pt-5 pb-1" data-scroll="">
          <div className="flex w-max items-start">
            <Centered>
              <StartPill start={chain.start} />
            </Centered>
            <Arrow />
            <div className="flex flex-col gap-5">
              {chain.nodes.map((node) => (
                <NodeView key={node.row.key} node={node} chain={chain} />
              ))}
            </div>
          </div>
        </div>
      )}
    </li>
  );
}

/** As tall as the first line of a card, its middle on theirs: a pill, an arrow. */
function Centered({ children }: { children: ReactNode }) {
  return <span className="flex h-9 shrink-0 items-center">{children}</span>;
}

function Arrow() {
  return (
    <Centered>
      <ArrowRight aria-hidden className="mx-1 size-3 text-muted-foreground" />
    </Centered>
  );
}

/** A workflow, the first link that follows it on its line, the others below it. */
function NodeView({ node, chain }: { node: ChainNode; chain: Chain }) {
  const [main, ...branches] = node.links;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-start">
        <Card
          row={node.row}
          repeat={node.repeat}
          elsewhere={
            node.row.application.id === chain.application.id ? undefined : node.row.application.name
          }
        />
        {main && <LinkView link={main} chain={chain} />}
      </div>
      {branches.length > 0 && (
        <ul className="ml-5 flex flex-col gap-5">
          {branches.map((link) => (
            <li
              key={`${link.kind}:${link.event.name}`}
              // An L from under the card to each branch: down, then right.
              className="relative flex items-start pl-4 before:absolute before:-top-5 before:bottom-0 before:left-0 before:border-l before:border-border after:absolute after:top-[1.125rem] after:left-0 after:w-3 after:border-t after:border-border last:before:bottom-auto last:before:h-[2.375rem]"
            >
              <LinkView link={link} chain={chain} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** An event after a workflow, and the workflows it starts. */
function LinkView({ link, chain }: { link: ChainLink; chain: Chain }) {
  return (
    <>
      {/* After a card, an arrow to the event; in a branch, the L leads to it. */}
      <Arrow />
      <Centered>
        <EventPill link={link} />
      </Centered>
      {link.next.length > 0 && (
        <>
          <Arrow />
          <div className="flex flex-col gap-5">
            {link.next.map((node) => (
              <NodeView key={node.row.key} node={node} chain={chain} />
            ))}
          </div>
        </>
      )}
    </>
  );
}

function EventPill({ link }: { link: ChainLink }) {
  const { found } = useView();
  const waits = link.kind === "waits";
  // An event and the wait it unblocks are in two chains, each drawn apart: the pill of each says
  // the other's workflows. An event a workflow waits for is not one nobody listens to (test of
  // 2026-12-13, J39).
  const across = waits ? link.event.emitters : link.event.waiters;
  const unheard = !waits && link.next.length === 0 && across.length === 0;
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-1 rounded-full border bg-card px-2 text-xs whitespace-nowrap",
        (waits || unheard) && "border-dashed border-muted-foreground/60",
        found.events.has(link.event.name) && "ring-2 ring-primary/60",
      )}
    >
      {waits ? (
        <>
          <Hourglass aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="text-muted-foreground">attend</span>
        </>
      ) : (
        <>
          <Zap aria-hidden className={EVENT_ICON} />
          <span className="sr-only">émet</span>
        </>
      )}
      <span className="font-mono">{link.event.name}</span>
      {unheard && <span className="sr-only">, que personne n'écoute</span>}
      {link.next.length > 0 && <span className="sr-only">, qui lance</span>}
      {across.length > 0 && (
        <span className="ml-0.5 border-l border-dashed border-muted-foreground/60 pl-1.5 text-muted-foreground">
          {waits ? "émis par" : "débloque"}{" "}
          {across.map((row, index) => (
            <span key={row.key}>
              {index > 0 && ", "}
              <span className="font-mono">{row.slug}</span>
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

/** What starts a chain, as a pill: a route, a schedule, an event from outside. */
function StartPill({ start }: { start: ChainStart }) {
  return (
    <span className="inline-flex h-7 items-center gap-1.5 rounded-md border bg-muted/40 px-2 text-xs whitespace-nowrap">
      <StartLabel start={start} />
    </span>
  );
}

/** What starts a chain, in a sentence or in its pill. */
function StartLabel({ start }: { start: ChainStart }) {
  if (start.kind === "event") {
    return (
      <span className="inline-flex items-center gap-1.5">
        {start.outside && <LogIn aria-hidden className="size-3.5 text-muted-foreground" />}
        <Zap aria-hidden className={EVENT_ICON} />
        <span className="font-mono text-foreground">{start.event.name}</span>{" "}
        <span className="text-muted-foreground">
          {start.outside ? "de l'extérieur" : "en boucle"}
        </span>
      </span>
    );
  }
  const origin = start.row.origin;
  if (origin?.type === "http" && origin.method && origin.path) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <MethodPill method={origin.method} />{" "}
        <span className="font-mono text-foreground">{origin.path}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-foreground">
      {origin?.type === "cron" && <Clock aria-hidden className="size-3.5 text-muted-foreground" />}
      {start.row.trigger}
    </span>
  );
}

/**
 * A workflow in a chain: chooses it. Pointed at, it outlines its other places; « dans … » above it
 * where it is in another API than the chain.
 */
function Card({
  row,
  repeat,
  elsewhere,
}: {
  row: FluxRow;
  repeat: ChainNode["repeat"];
  elsewhere: string | undefined;
}) {
  const view = useView();
  const count = view.counts.get(row.key) ?? 1;
  const chosen = view.selected === row.key;
  const lit = view.hovered === row.key || view.found.rows.has(row.key);
  const named = row.name !== row.slug;
  return (
    <div className="relative shrink-0">
      {elsewhere && (
        <span className="absolute bottom-full left-0 mb-0.5 text-[0.7rem] whitespace-nowrap text-muted-foreground">
          dans {elsewhere}
        </span>
      )}
      <button
        type="button"
        data-flux-card={row.key}
        data-lit={lit || undefined}
        aria-pressed={chosen}
        // The slug and the name whole, which a narrow card cuts.
        title={named ? `${row.slug} · ${row.name}` : row.slug}
        onClick={() => view.onSelect(row.key)}
        onMouseEnter={() => view.onHover(row.key)}
        onMouseLeave={() => view.onHover(undefined)}
        onFocus={() => view.onHover(row.key)}
        onBlur={() => view.onHover(undefined)}
        className={cn(
          "flex w-44 flex-col gap-0.5 rounded-lg border bg-card px-2.5 py-2 text-left transition-colors outline-none hover:border-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11",
          lit && "ring-2 ring-primary/60",
          // A ring, not a tint: the grey of the name would fall under 4.5:1 on a tinted card.
          chosen && "border-primary ring-1 ring-primary",
        )}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <Workflow aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate font-mono text-[0.8rem] font-semibold">{row.slug}</span>{" "}
          {count > 1 && (
            <span className="ml-auto shrink-0 rounded border px-1 font-mono text-[0.7rem] text-muted-foreground">
              ×{count}
              <span className="sr-only">, dans {count} chaînes</span>
            </span>
          )}
        </span>
        {(named || row.disabled || row.failed > 0 || row.late) && (
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            {row.disabled && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded border px-1 text-[0.7rem]">
                <Ban aria-hidden className="size-3" /> désactivé
              </span>
            )}
            {named && <span className="min-w-0 truncate">{row.name}</span>}{" "}
            {row.failed > 0 && (
              <span
                className={cn(
                  "ml-auto shrink-0 rounded bg-status-failed/15 px-1 font-mono text-[0.7rem]",
                  STATUS_TEXT.failed,
                )}
              >
                {formatCount(row.failed)}
                <span className="sr-only"> {plural(row.failed, "échec")} en 24 h</span>
              </span>
            )}
            {row.late && (
              <span className="ml-auto inline-flex shrink-0 items-center text-status-waiting">
                <Hourglass aria-hidden className="size-3" />
                <span className="sr-only">en retard</span>
              </span>
            )}
          </span>
        )}
        {repeat && (
          <span className="text-[0.7rem] text-muted-foreground">
            {repeat === "loop" ? "revient en début de boucle" : "suite déjà dessinée plus haut"}
          </span>
        )}
      </button>
    </div>
  );
}
