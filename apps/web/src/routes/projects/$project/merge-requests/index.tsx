import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { useProjectOf } from "#src/components/environment-state";
import { MissingProject } from "#src/components/load-state";
import { MergeRequests } from "#src/components/merge-requests";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader, projectCrumb } from "#src/components/page-header";
import type { RequestsSearch } from "#src/lib/request-query";

const search = z.object({
  /** Which requests: all, those open, merged or closed. */
  state: z.enum(["open", "merged", "closed"]).optional().catch(undefined),
  /** The branch they are merged into. */
  target: z.string().optional().catch(undefined),
  /** Words a number, a title, a branch or an author holds. */
  q: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/projects/$project/merge-requests/")({
  validateSearch: search,
  component: MergeRequestsPage,
});

/** The merge requests of a project (ADR 0029): the open ones first, then the others. */
function MergeRequestsPage() {
  const { t } = useTranslation("common");
  const params = Route.useParams();
  const query = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { projects, project, missing } = useProjectOf(params.project);
  return (
    <>
      <PageTitle parts={[t("nav.mergeRequests"), project?.name]} />
      <PageHeader
        crumbs={[
          projectCrumb(params.project, { project, missing }),
          { label: t("nav.mergeRequests") },
        ]}
      />
      {project ? (
        <PageBody className="gap-4">
          <MergeRequests
            key={project.id}
            project={project}
            search={query}
            onSearch={(change) =>
              void navigate({
                search: (previous: RequestsSearch) => ({ ...previous, ...change }),
                replace: true,
              })
            }
          />
        </PageBody>
      ) : (
        <MissingProject query={projects} heading={t("nav.mergeRequests")} />
      )}
    </>
  );
}
