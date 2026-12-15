import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { useProjectOf } from "#src/components/environment-state";
import { MissingProject } from "#src/components/load-state";
import { MERGE_REQUEST_TABS, MergeRequestPage } from "#src/components/merge-requests";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader, projectCrumb } from "#src/components/page-header";
import { mergeRequestsLink } from "#src/lib/links";

export const Route = createFileRoute("/projects/$project/merge-requests/$number")({
  // The tab shown; none: its commits.
  validateSearch: z.object({
    tab: z.enum(MERGE_REQUEST_TABS).optional().catch(undefined),
  }),
  component: MergeRequestRoute,
});

/** A number of a request, as the API takes it; null for anything else in the address. */
function numberOf(param: string) {
  return /^[1-9]\d{0,9}$/.test(param) && Number(param) <= 2_147_483_647 ? Number(param) : null;
}

/** A merge request (ADR 0029): what merging it would do, and what it brings, in tabs. */
function MergeRequestRoute() {
  const { t } = useTranslation(["requests", "common"]);
  const params = Route.useParams();
  const { tab } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { projects, project, missing } = useProjectOf(params.project);
  const number = numberOf(params.number);
  return (
    <>
      <PageTitle parts={[t("one.page", { number: params.number }), project?.name]} />
      <PageHeader
        crumbs={[
          projectCrumb(params.project, { project, missing }),
          { label: t("common:nav.mergeRequests"), link: mergeRequestsLink(params.project) },
          { label: `#${params.number}` },
        ]}
      />
      {project ? (
        <PageBody width="narrow" className="gap-4">
          <MergeRequestPage
            key={`${project.id}:${params.number}`}
            project={project}
            number={number}
            tab={tab ?? "commits"}
            onTab={(next) =>
              void navigate({
                search: (previous) => ({
                  ...previous,
                  tab: next === "commits" ? undefined : next,
                }),
                replace: true,
              })
            }
          />
        </PageBody>
      ) : (
        <MissingProject query={projects} heading={t("one.title")} width="narrow" />
      )}
    </>
  );
}
