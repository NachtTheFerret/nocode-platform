import { restoreVersion } from "@repo/element-index";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { History } from "lucide-react";
import { useState } from "react";

import {
  listDrafts,
  readElementIndex,
  readVersionSource,
  useGetRepository,
} from "#src/api/generated/api";
import type { Project } from "#src/api/generated/api.schemas";
import { saveCreation, settledFile } from "#src/components/new-element";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Button } from "#src/components/ui/button";
import { textLink } from "#src/components/ui/text-link";
import { announce } from "#src/lib/announce";
import { fileName } from "#src/lib/files";
import { projectEditorLink } from "#src/lib/links";
import { cn } from "#src/lib/utils";

type Environment = Project["environments"][number];

/** What « Restaurer » said: a sentence, and the file to open in the editor once it wrote one. */
interface Said {
  text: string;
  failed: boolean;
  open?: { branch: string; path: string };
}

/**
 * « Restaurer le code de la vN » under a run blocked for its absent version (ADR 0022): the code
 * of that version, from the branch the environment follows or the newest commit of its history
 * that had it, written back as drafts beside the workflow and listed in its module. The run
 * starts again once that code is committed and deployed there. For `runs` of them, on the page of
 * their workflow.
 */
export function RestoreVersion({
  project,
  environment,
  workflow,
  version,
  runs = 1,
}: {
  project: Project;
  environment: Environment;
  workflow: string;
  version: number;
  runs?: number;
}) {
  const queryClient = useQueryClient();
  const repository = useGetRepository(project.id, { query: { retry: false } });
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<Said>();
  const workspace = repository.data?.workspace;
  // No repository in the tool: nothing to restore from.
  if (!workspace) return null;
  const branch = environment.branch ?? workspace.defaultBranch;
  const protectedBy = project.environments.find(
    (candidate) => candidate.protected && candidate.branch === branch,
  );

  const [go, cancel] =
    runs > 1
      ? ["les runs repartiront", "annulez les runs"]
      : ["le run repartira", "annulez le run"];

  const restore = async () => {
    setSaid(undefined);
    setSending(true);
    try {
      let source;
      try {
        source = await readVersionSource(project.id, { branch, slug: workflow, version });
      } catch (error) {
        if ((error as { status?: number }).status !== 404) throw error;
        setSaid({
          text: `Aucun commit de ${branch} ne garde la version ${version} de ${workflow} : ${cancel}.`,
          failed: true,
        });
        return;
      }
      if (source.inHead) {
        setSaid({
          text: `La version ${version} est déjà dans ${branch} (${fileName(source.path)}) : déployez ${branch} sur ${environment.name}, et ${go}.`,
          failed: false,
          open: { branch, path: source.path },
        });
        return;
      }
      const found = `La version ${version} est dans le commit ${source.commit.slice(0, 7)} (${source.path})`;
      if (protectedBy) {
        setSaid({
          text: `${found}. La branche ${branch} est protégée par ${protectedBy.name} : restaurez-la sur une autre branche, puis fusionnez-la.`,
          failed: true,
        });
        return;
      }
      const index = await readElementIndex(project.id, { branch });
      const current = index.elements.find(
        (element) =>
          element.kind === "workflow" && element.slug === workflow && element.modules?.length,
      );
      const modulePath = current?.kind === "workflow" ? current.modules?.[0] : undefined;
      if (modulePath === undefined) {
        setSaid({
          text: `${found}, mais aucun module de ${branch} ne déclare ${workflow} : restaurez le fichier à la main.`,
          failed: true,
        });
        return;
      }
      const [drafts, moduleSettled] = await Promise.all([
        listDrafts(project.id, { branch }),
        settledFile(project.id, branch, modulePath),
      ]);
      if ("failure" in moduleSettled) {
        setSaid({ text: moduleSettled.failure, failed: true });
        return;
      }
      if (!moduleSettled.shown) {
        setSaid({ text: `${modulePath} ne se lit pas : rien n'est restauré.`, failed: true });
        return;
      }
      const restored = restoreVersion({
        path: source.path,
        text: source.content ?? "",
        version,
        module: { path: modulePath, text: moduleSettled.shown.text },
      });
      if ("refused" in restored) {
        setSaid({ text: restored.refused, failed: true });
        return;
      }
      await saveCreation({
        projectId: project.id,
        branch,
        drafts,
        files: restored.files,
        read: new Map([[modulePath, moduleSettled.shown]]),
        queryClient,
      });
      const text = `Code de la version ${version} restauré en brouillon dans ${fileName(restored.keptPath)}, sur ${branch}. Commitez-le, puis déployez ${branch} sur ${environment.name} : ${go}.`;
      setSaid({ text, failed: false, open: { branch, path: restored.keptPath } });
      announce(text);
    } catch (error) {
      setSaid({ text: `Rien n'est restauré : ${repositoryRefusal(error)}`, failed: true });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button size="sm" variant="outline" disabled={sending} onClick={() => void restore()}>
        <History aria-hidden />
        {sending ? "Recherche du code…" : `Restaurer le code de la v${version}`}
      </Button>
      {said !== undefined && (
        <p
          role={said.failed ? "alert" : "status"}
          className={cn("text-sm", said.failed && "text-destructive")}
        >
          {said.text}{" "}
          {said.open && (
            <Link {...projectEditorLink(project.slug, said.open)} className={textLink}>
              Ouvrir dans l'éditeur
            </Link>
          )}
        </p>
      )}
    </div>
  );
}
