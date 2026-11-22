import { Link } from "@tanstack/react-router";
import { CircleX, TriangleAlert } from "lucide-react";

import { useReadElementIndex } from "#src/api/generated/api";
import type { ElementIndex, Project } from "#src/api/generated/api.schemas";
import { KIND_WORDS, TriggerChip } from "#src/components/element-heading";
import { QueryState } from "#src/components/load-state";
import { repositoryRefusal } from "#src/components/repository-settings";
import { countOf } from "#src/lib/format";
import { projectEditorLink } from "#src/lib/links";

type Element = ElementIndex["elements"][number];

const ORDER = ["workflow", "event", "table", "function"] as const;
const PLURALS = {
  workflow: "Workflows",
  event: "Événements",
  table: "Tables",
  function: "Fonctions",
};

const identityOf = (element: Element) =>
  element.kind === "workflow" || element.kind === "function" ? element.slug : element.name;
const labelOf = (element: Element) =>
  element.kind === "workflow" || element.kind === "function" ? element.name : undefined;
const fileOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * The elements of a branch, as the execution server reads its code (ADR 0020), and what is wrong
 * with them: on the editor's home, each one a link to its file.
 */
export function ElementIndexPanel({ project, branch }: { project: Project; branch: string }) {
  const index = useReadElementIndex(project.id, { branch }, { query: { staleTime: 30_000 } });
  return (
    <section aria-labelledby="elements-title" className="flex flex-col gap-3">
      <h2 id="elements-title" className="text-sm font-semibold">
        Éléments
      </h2>
      <QueryState
        query={index}
        loading="Lecture des éléments de la branche…"
        error={
          index.isError
            ? `Les éléments de la branche n'ont pas pu se lire. ${repositoryRefusal(index.error)}`
            : undefined
        }
      >
        {(data) => <IndexBody project={project} branch={branch} index={data} />}
      </QueryState>
    </section>
  );
}

function IndexBody({
  project,
  branch,
  index,
}: {
  project: Project;
  branch: string;
  index: ElementIndex;
}) {
  const link = (path: string) => projectEditorLink(project.slug, { branch, path });
  if (index.elements.length === 0 && index.problems.length === 0) {
    return <p className="text-sm text-muted-foreground">Aucun élément sur cette branche.</p>;
  }
  return (
    <>
      {index.problems.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="text-xs font-medium text-muted-foreground">
            Problèmes · {index.problems.length}
          </h3>
          <ul className="flex flex-col gap-1 text-sm">
            {index.problems.map((problem) => (
              <li
                key={`${problem.path}:${problem.code}:${problem.at?.from ?? 0}`}
                className="flex gap-2"
              >
                {problem.severity === "error" ? (
                  <CircleX
                    aria-label="Erreur"
                    className="mt-0.5 size-4 shrink-0 text-destructive"
                  />
                ) : (
                  <TriangleAlert
                    aria-label="Avertissement"
                    className="mt-0.5 size-4 shrink-0 text-status-waiting"
                  />
                )}
                <span>
                  {problem.message}{" "}
                  <Link
                    {...link(problem.path)}
                    className="font-mono text-xs underline-offset-4 hover:underline"
                  >
                    {fileOf(problem.path)}
                    {problem.at ? `:${problem.at.line}` : ""}
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {ORDER.map((kind) => {
        const elements = index.elements
          .filter((element) => element.kind === kind)
          .toSorted((a, b) => (identityOf(a) ?? a.path).localeCompare(identityOf(b) ?? b.path));
        if (elements.length === 0) return null;
        return (
          <div key={kind} className="flex flex-col gap-1">
            <h3 className="text-xs font-medium text-muted-foreground">
              {PLURALS[kind]} · {elements.length}
            </h3>
            <ul className="flex flex-col gap-1 text-sm">
              {elements.map((element) => (
                <li
                  key={`${element.path}:${element.at.from}`}
                  className="flex min-w-0 items-center gap-2"
                >
                  <Link
                    {...link(element.path)}
                    className="truncate font-mono underline-offset-4 hover:underline"
                    title={`${KIND_WORDS[element.kind]} · ${element.path}`}
                  >
                    {identityOf(element) ?? fileOf(element.path)}
                  </Link>
                  {element.kind === "workflow" && element.version > 1 && (
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">
                      v{element.version}
                    </span>
                  )}
                  {labelOf(element) !== undefined && (
                    <span className="truncate text-xs text-muted-foreground">
                      {labelOf(element)}
                    </span>
                  )}
                  <TriggerChip element={element} />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {index.truncated && (
        <p className="text-xs text-muted-foreground">
          {countOf(index.elements.length, "élément lu", "éléments lus")} : les autres fichiers sont
          trop nombreux ou trop gros pour l'index.
        </p>
      )}
    </>
  );
}
