import { Link } from "@tanstack/react-router";
import { CodeXml, Hourglass, List, Workflow, X, Zap } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { useTranslation, Trans } from "react-i18next";

import type { AdminWorkflowsWorkflowsItem } from "#src/api/generated/api.schemas";
import { MethodPill } from "#src/components/routes";
import { STATUS_TEXT } from "#src/components/status";
import { Time } from "#src/components/time";
import { Button, buttonVariants } from "#src/components/ui/button";
import { DrawerEdge, useDrawerWidth } from "#src/components/ui/drawer-edge";
import { Shown } from "#src/components/ui/shown";
import { textLink } from "#src/components/ui/text-link";
import { ACTIVE } from "#src/components/workflow-view";
import { listOfNodes } from "#src/lib/format";
import {
  applicationLink,
  type EnvironmentPlace,
  projectEditorLink,
  runsLink,
  workflowLink,
} from "#src/lib/links";
import { cn } from "#src/lib/utils";

import { type FluxChains, startText } from "./chains";
import type { FluxGraph, FluxRow } from "./graph";

/** A term of the drawer and what it says. */
function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="flex min-w-0 flex-col gap-1">{children}</dd>
    </>
  );
}

/**
 * The drawer of a workflow chosen in the Flux (R-flux-chaines), short: its application, its
 * trigger, what launches it and in which chain, what it emits and to whom, what it waits for, its
 * runs of the last hours; its code in the editor, its runs. Over the page, not modal: another card
 * swaps it, Escape closes it.
 */
export function ChainDrawer({
  row,
  graph,
  model,
  read,
  place,
  project,
  branch,
  onSelect,
  onClose,
}: {
  row: FluxRow;
  graph: FluxGraph;
  model: FluxChains;
  /** What the database of the environment says of the workflow: unread, or unknown there. */
  read: AdminWorkflowsWorkflowsItem | undefined;
  place: EnvironmentPlace;
  /** The slug of the project, whose editor opens the workflow. */
  project: string;
  /** The branch the environment runs, which the editor opens. */
  branch: string | null;
  onSelect: (key: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(["flow", "common", "workflows"]);
  const heading = useRef<HTMLHeadingElement>(null);
  const size = useDrawerWidth("flux");
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [row.key]);
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        onClose();
      }
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);

  const eventOf = (name: string) => graph.events.find((event) => event.name === name);
  const chainsOf = (key: string) =>
    model.chains.filter((chain) => chain.rows.some((item) => item.key === key));
  const pick = (target: FluxRow) => (
    <button
      key={target.key}
      type="button"
      onClick={() => onSelect(target.key)}
      className={cn("hit-area self-start text-left font-mono text-[0.8rem]", textLink)}
    >
      {target.slug}
    </button>
  );
  const heard = row.listens === undefined ? undefined : eventOf(row.listens);
  const origin = row.origin;
  const active = read ? ACTIVE.reduce((sum, status) => sum + (read.runs[status] ?? 0), 0) : 0;

  return (
    <section
      aria-labelledby="flux-drawer"
      className="fixed top-(--header-h) right-0 bottom-0 z-20 flex w-[min(var(--pane-w,26rem),calc(100vw-2rem))] flex-col border-l bg-card pr-(--safe-right) pb-(--safe-bottom) shadow-[-16px_0_40px_-8px_var(--pane-shadow)] [--pane-shadow:var(--edge-shadow)] dark:[--pane-shadow:oklch(0_0_0/0.85)]"
      style={size.width === undefined ? undefined : { width: size.width }}
    >
      <DrawerEdge label={t("drawer.width")} size={size} />
      <div className="flex items-start gap-2 border-b p-3">
        <Workflow aria-hidden className="mt-1 size-4 shrink-0 text-muted-foreground" />
        <h2
          ref={heading}
          id="flux-drawer"
          tabIndex={-1}
          className="min-w-0 flex-1 text-sm outline-none"
        >
          <Link
            {...workflowLink(place, row.slug)}
            className={cn("hit-area font-mono text-base font-semibold", textLink)}
          >
            {row.slug}
          </Link>
          {row.name !== row.slug && <span className="text-muted-foreground"> · {row.name}</span>}
        </h2>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("common:actions.close")}
          onClick={onClose}
        >
          <X aria-hidden />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3" data-scroll="">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm">
          <Fact term={t("common:words.application")}>
            <Link
              {...applicationLink(place, row.application.slug)}
              className={cn("hit-area self-start", textLink)}
            >
              {row.application.name}
            </Link>
          </Fact>
          <Fact term={t("workflows:columns.trigger")}>
            {row.listens ? (
              <span className="inline-flex items-center gap-1.5">
                <Zap aria-hidden className="size-3.5 text-amber-600 dark:text-amber-400" />
                <span className="font-mono">{row.listens}</span>
              </span>
            ) : origin?.type === "http" && origin.method && origin.path ? (
              <span className="inline-flex items-center gap-1.5">
                <MethodPill method={origin.method} />
                <span className="font-mono">{origin.path}</span>
              </span>
            ) : (
              <span>{row.trigger}</span>
            )}
          </Fact>
          {heard && (
            <Fact term={t("drawer.startedBy")}>
              {heard.emitters.length === 0 ? (
                <span className="text-muted-foreground">{t("drawer.startedOutside")}</span>
              ) : (
                heard.emitters.map((emitter) => {
                  const chains = chainsOf(emitter.key);
                  return (
                    <span key={emitter.key} className="flex flex-col">
                      {pick(emitter)}
                      {chains.length > 0 && (
                        <span className="text-xs text-muted-foreground">
                          <Trans
                            t={t}
                            i18nKey="inChains"
                            count={chains.length}
                            components={{
                              names: (
                                <Shown
                                  what={listOfNodes(
                                    chains.map((chain) => (
                                      <span key={chain.key} className="font-mono">
                                        {startText(chain.start)}
                                      </span>
                                    )),
                                  )}
                                />
                              ),
                            }}
                          />
                        </span>
                      )}
                    </span>
                  );
                })
              )}
            </Fact>
          )}
          {row.emits.length > 0 && (
            <Fact term={t("drawer.emits")}>
              {row.emits.map((name) => {
                const listeners = eventOf(name)?.listeners ?? [];
                // The workflows that wait for it: it unblocks them, in a chain of their own (J39).
                const waiters = eventOf(name)?.waiters ?? [];
                return (
                  <span key={name} className="flex flex-wrap items-center gap-x-1.5">
                    <Zap aria-hidden className="size-3.5 text-amber-600 dark:text-amber-400" />
                    <span className="font-mono">{name}</span>
                    {listeners.length === 0 ? (
                      waiters.length === 0 && (
                        <span className="text-xs text-muted-foreground">{t("drawer.unheard")}</span>
                      )
                    ) : (
                      <>
                        <span className="text-muted-foreground">→</span>
                        {listeners.map((listener, index) => (
                          <span key={listener.key}>
                            {index > 0 && ", "}
                            {pick(listener)}
                          </span>
                        ))}
                      </>
                    )}
                    {waiters.length > 0 && (
                      <>
                        <span className="text-xs text-muted-foreground">
                          {t("drawer.unblocks")}
                        </span>
                        {waiters.map((waiter, index) => (
                          <span key={waiter.key}>
                            {index > 0 && ", "}
                            {pick(waiter)}
                          </span>
                        ))}
                      </>
                    )}
                  </span>
                );
              })}
            </Fact>
          )}
          {row.waits.length > 0 && (
            <Fact term={t("drawer.waits")}>
              {row.waits.map((name) => {
                const emitters = eventOf(name)?.emitters ?? [];
                return (
                  <span key={name} className="flex flex-col">
                    <span className="inline-flex items-center gap-1.5">
                      <Hourglass aria-hidden className="size-3.5 text-muted-foreground" />
                      <span className="font-mono">{name}</span>
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {emitters.length === 0 ? (
                        t("drawer.comesFromOutside")
                      ) : (
                        <Trans
                          t={t}
                          i18nKey="link.emittedBy"
                          components={{
                            names: (
                              <Shown
                                what={emitters.map((emitter, index) => (
                                  <span key={emitter.key}>
                                    {index > 0 && ", "}
                                    {pick(emitter)}
                                  </span>
                                ))}
                              />
                            ),
                          }}
                        />
                      )}
                    </span>
                  </span>
                );
              })}
            </Fact>
          )}
          {(row.disabled || row.late) && (
            <Fact term={t("common:fields.state")}>
              {row.disabled && <span>{t("workflows:state.disabled")}</span>}
              {row.late && <span className="text-status-waiting">{t("workflows:state.late")}</span>}
            </Fact>
          )}
          <Fact
            term={
              read?.recent ? t("drawer.runsOf", { hours: read.recent.hours }) : t("common:nav.runs")
            }
          >
            {read ? (
              <span className="flex flex-wrap gap-1.5">
                {read.recent && (
                  <span className="rounded-full border px-2 py-0.5 text-xs">
                    {t("drawer.started", { count: read.recent.runs })}
                  </span>
                )}
                <span className="rounded-full border px-2 py-0.5 text-xs">
                  {t("drawer.active", { count: active })}
                </span>
                {read.recent && (
                  <span
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-xs",
                      read.recent.failed > 0 && STATUS_TEXT.failed,
                    )}
                  >
                    {t("drawer.failures", { count: read.recent.failed })}
                  </span>
                )}
              </span>
            ) : (
              <span className="text-muted-foreground">{t("drawer.unread")}</span>
            )}
            {read?.lastFailedAt && (
              <span className="text-xs text-muted-foreground">
                {t("drawer.lastFailure")} <Time value={read.lastFailedAt} />
              </span>
            )}
          </Fact>
        </dl>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t p-3 pointer-coarse:py-4">
        <Link
          {...projectEditorLink(project, { branch: branch ?? undefined, workflow: row.slug })}
          className={buttonVariants({ size: "sm" })}
        >
          <CodeXml aria-hidden /> {t("common:actions.openInEditor")}
        </Link>
        <Link
          {...runsLink(place, { workflow: row.slug })}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          <List aria-hidden /> {t("drawer.seeRuns")}
        </Link>
      </div>
    </section>
  );
}
