import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { getListDraftsQueryKey, useListDrafts } from "#src/api/generated/api";
import type { Application, Project } from "#src/api/generated/api.schemas";
import { DeleteFileDialog } from "#src/components/delete-file-dialog";
import { deleteAsDrafts } from "#src/components/deletion-plan";
import { Button } from "#src/components/ui/button";
import { textLink } from "#src/components/ui/text-link";
import { projectEditorLink } from "#src/lib/links";

/**
 * « Retirer… » an application whose folder is in the repository (test of 2026-12-15, L15): nothing
 * in the settings said that its folder had to go first, nor how. Its folder is deleted as drafts of
 * `branch`, as from the explorer of the editor, where the person commits them; until then the row
 * says they wait. Once the folder is on none of the branches read, the row deletes the application.
 */
export function RemoveApplication({
  project,
  application,
  branch,
}: {
  project: Project;
  application: Application;
  /** The branch the work is done on: the one Dev runs, or the default one. */
  branch: string;
}) {
  const { t } = useTranslation("projects");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const list = useListDrafts(project.id, { branch });
  const drafts = new Map((list.data?.drafts ?? []).map((draft) => [draft.path, draft]));
  // As they were when it was asked: the dialog keeps what it says while it closes.
  const [asked, setAsked] = useState<{ drafts: typeof drafts; open: boolean }>();
  const folder = `apps/${application.slug}`;
  const waiting = drafts.get(`${folder}/package.json`)?.kind === "deleted";
  return (
    <>
      {waiting ? (
        <p className="max-w-52 py-1 text-left text-xs text-muted-foreground">
          {t("applications.removing", { branch })}{" "}
          <Link {...projectEditorLink(project.slug, { branch })} className={textLink}>
            {t("applications.openChanges")}
          </Link>
        </p>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          aria-label={t("applications.removeNamed", { name: application.name })}
          // Its files may have drafts, which go with them: said once they are read.
          disabled={list.data === undefined}
          onClick={() => setAsked({ drafts, open: true })}
        >
          {t("applications.remove")}
        </Button>
      )}
      {asked && (
        <DeleteFileDialog
          projectId={project.id}
          environments={project.environments}
          applications={project.applications}
          path={folder}
          folder
          branch={branch}
          drafts={asked.drafts}
          open={asked.open}
          onOpenChange={(open) => setAsked({ ...asked, open })}
          onDelete={async (files, plan) => {
            try {
              await deleteAsDrafts(queryClient, project.id, branch, files, plan);
            } finally {
              await queryClient.invalidateQueries({
                queryKey: getListDraftsQueryKey(project.id, { branch }),
              });
            }
          }}
          onShow={(path, line) =>
            void navigate(projectEditorLink(project.slug, { branch, path, line }))
          }
        />
      )}
    </>
  );
}
