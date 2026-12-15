import { Link } from "@tanstack/react-router";
import { GitMerge, GitPullRequest, GitPullRequestClosed, type LucideIcon } from "lucide-react";
import { Trans, useTranslation } from "react-i18next";

import type { MergeRequest } from "#src/api/generated/api.schemas";
import { statusClass } from "#src/components/status";
import { Time } from "#src/components/time";
import { sentenceLink, textLink } from "#src/components/ui/text-link";
import { mergeRequestLink } from "#src/lib/links";
import { cn } from "#src/lib/utils";

const STATES: Record<MergeRequest["state"], { status: string; icon: LucideIcon }> = {
  open: { status: "running", icon: GitPullRequest },
  merged: { status: "completed", icon: GitMerge },
  closed: { status: "cancelled", icon: GitPullRequestClosed },
};

export function StatePill({ state }: { state: MergeRequest["state"] }) {
  const { t } = useTranslation("requests");
  const { status, icon: Icon } = STATES[state];
  const { text, tint } = statusClass(status);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full py-0.5 pr-2.5 pl-1.5 text-xs font-medium whitespace-nowrap",
        text,
        tint,
      )}
    >
      <Icon aria-hidden className="size-3.5" />
      {t(`states.${state}`)}
    </span>
  );
}

/** Two branches, the source into the target. */
export function BranchPair({ source, target }: { source: string; target: string }) {
  return (
    <span className="font-mono">
      {source} → {target}
    </span>
  );
}

/** Merge requests, in the order they came in: a table from 48rem of the page, cards on a phone. */
export function MergeRequestRows({
  project,
  requests,
}: {
  /** The slug of their project. */
  project: string;
  requests: MergeRequest[];
}) {
  return (
    <>
      <RequestsTable project={project} requests={requests} />
      <RequestCards project={project} requests={requests} />
    </>
  );
}

/** Its author and its end from 64rem, where the page has the room. */
function RequestsTable({ project, requests }: { project: string; requests: MergeRequest[] }) {
  const { t } = useTranslation(["requests", "common"]);
  const wide = "hidden @5xl/page:table-cell";
  return (
    <div className="hidden min-w-0 overflow-x-auto rounded-xl border @3xl/page:block">
      <table aria-label={t("common:nav.mergeRequests")} className="w-full text-sm">
        <thead className="text-left text-xs whitespace-nowrap text-muted-foreground">
          <tr className="border-b">
            <th scope="col" className="px-4 py-2 font-medium">
              {t("columns.request")}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {t("columns.branches")}
            </th>
            <th scope="col" className={cn("px-3 py-2 font-medium", wide)}>
              {t("author")}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {t("columns.opened")}
            </th>
            <th scope="col" className={cn("px-3 py-2 font-medium", wide)}>
              {t("columns.ended")}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {t("common:fields.state")}
            </th>
          </tr>
        </thead>
        <tbody>
          {requests.map((request) => {
            const ended = request.mergedAt ?? request.closedAt;
            return (
              <tr key={request.number} className="border-b last:border-0 hover:bg-row-hover">
                <th scope="row" className="min-w-44 px-4 py-2 text-left font-normal">
                  <Link
                    {...mergeRequestLink(project, request.number)}
                    className={cn("hit-area wrap-anywhere", textLink)}
                  >
                    <span className="text-muted-foreground">#{request.number}</span> {request.title}
                  </Link>
                </th>
                <td className="px-3 py-2 text-[0.8rem] wrap-anywhere text-muted-foreground">
                  <BranchPair source={request.source} target={request.target} />
                </td>
                <td className={cn("px-3 py-2 whitespace-nowrap text-muted-foreground", wide)}>
                  {request.author.name}
                </td>
                <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">
                  <Time value={request.createdAt} />
                </td>
                <td className={cn("px-3 py-2 whitespace-nowrap text-muted-foreground", wide)}>
                  {ended === null ? "—" : <Time value={ended} />}
                </td>
                <td className="px-3 py-2">
                  <StatePill state={request.state} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function RequestCards({ project, requests }: { project: string; requests: MergeRequest[] }) {
  const { t } = useTranslation(["requests", "common"]);
  return (
    <ul aria-label={t("common:nav.mergeRequests")} className="flex flex-col gap-2 @3xl/page:hidden">
      {requests.map((request) => (
        <li
          key={request.number}
          className="flex min-w-0 flex-col gap-1 rounded-lg border bg-card p-3 text-xs text-muted-foreground"
        >
          <span className="flex items-start gap-x-2">
            <Link
              {...mergeRequestLink(project, request.number)}
              className={cn(
                "hit-area min-w-0 text-sm font-medium wrap-anywhere text-foreground",
                sentenceLink,
              )}
            >
              <span className="text-muted-foreground">#{request.number}</span> {request.title}
            </Link>
            <span className="ml-auto shrink-0">
              <StatePill state={request.state} />
            </span>
          </span>
          <span className="wrap-anywhere">
            <BranchPair source={request.source} target={request.target} />
          </span>
          <span>
            <Trans
              t={t}
              i18nKey="openedBy"
              values={{ name: request.author.name }}
              components={{ when: <Time value={request.createdAt} /> }}
            />
          </span>
        </li>
      ))}
    </ul>
  );
}
