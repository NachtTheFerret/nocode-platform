import { useQueries } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { useTranslation, Trans } from "react-i18next";

import { getReadRepositoryFileQueryOptions } from "#src/api/generated/api";
import { IconButton } from "#src/components/ui/icon-button";
import type { ReferenceList } from "#src/components/use-code-commands";
import type { CodeLocation } from "#src/lib/code-locations";
import { fileName } from "#src/lib/files";

/** The line of a text, from 0, its indent left out. */
const lineOf = (text: string | null | undefined, line: number) =>
  text?.split("\n")[line]?.replace(/\r$/, "").trim();

/**
 * The references of a name (Maj F12, F-code-outils): under the code, by file, this one first. Each
 * opens its place; the other files show their line as the branch has it, as TypeScript read them.
 */
export function ReferencesPanel({
  projectId,
  branch,
  path,
  text,
  list,
  onOpen,
  onClose,
}: {
  projectId: string;
  branch: string;
  /** The file open: its lines are read in what it shows. */
  path: string;
  text: string;
  list: ReferenceList;
  onOpen: (location: CodeLocation) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("editor");
  const files = [...new Set(list.items.map((item) => item.path))];
  const others = files.filter((file) => file !== path);
  const reads = useQueries({
    queries: others.map((file) =>
      getReadRepositoryFileQueryOptions(
        projectId,
        { branch, path: file },
        { query: { staleTime: 30_000 } },
      ),
    ),
  });
  const textOf = (file: string) =>
    file === path ? text : reads[others.indexOf(file)]?.data?.content;
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  // Opened from the keys of the code: the list takes the focus, to be read and walked.
  useEffect(() => {
    heading.current?.focus();
  }, [list]);
  return (
    <section
      aria-labelledby={titleId}
      className="flex max-h-[40%] min-h-0 shrink-0 flex-col border-t"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="flex items-center gap-2 py-1 pr-2 pl-4">
        <h2
          id={titleId}
          ref={heading}
          tabIndex={-1}
          className="flex-1 text-sm font-semibold outline-none"
        >
          <Trans
            t={t}
            i18nKey="code.referencesOf"
            values={{ name: list.name }}
            components={{ code: <code className="font-mono" /> }}
          />{" "}
          <span className="font-normal text-muted-foreground">
            ·{" "}
            {t("code.referenceCount", {
              count: list.items.length,
              files: t("files.count", { count: files.length }),
            })}
          </span>
        </h2>
        <IconButton label={t("code.closeReferences")} onClick={onClose}>
          <X aria-hidden />
        </IconButton>
      </div>
      <div className="min-h-0 overflow-auto pb-2">
        {files.map((file) => (
          <div key={file}>
            <h3 className="px-4 pt-1 text-xs text-muted-foreground" title={file}>
              <span className="font-medium text-foreground">{fileName(file)}</span>{" "}
              <span className="font-mono">{file}</span>
            </h3>
            <ul>
              {list.items
                .filter((item) => item.path === file)
                .map((item) => (
                  <li key={`${item.range.start.line}:${item.range.start.character}`}>
                    <button
                      type="button"
                      className="flex w-full items-baseline gap-3 px-4 py-0.5 text-left font-mono text-xs outline-none hover:bg-muted focus-visible:bg-muted focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
                      onClick={() => onOpen(item)}
                    >
                      <span className="w-12 shrink-0 text-right text-muted-foreground">
                        {item.range.start.line + 1}
                      </span>
                      <span className="truncate">
                        {lineOf(textOf(file), item.range.start.line) ?? "…"}
                      </span>
                    </button>
                  </li>
                ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
