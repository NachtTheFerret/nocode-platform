import { hasConflictMarks } from "@repo/schemas";
import { useQuery, type UseQueryOptions } from "@tanstack/react-query";
import { lazy, Suspense, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import type {
  MergeConflict,
  MergeConflicts,
  RepositoryError,
} from "#src/api/generated/api.schemas";
import { DiffTable } from "#src/components/diff-table";
import { LoadError } from "#src/components/load-state";
import { repositoryRefusal } from "#src/components/repository-refusal";
import { Field, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { Segmented } from "#src/components/ui/segmented";
import { diffLines } from "#src/lib/diff";
import { fileName, folderOf, languageOf } from "#src/lib/files";
import { cn } from "#src/lib/utils";

const FileEditor = lazy(() => import("#src/components/file-editor"));

export type ConflictFile = MergeConflicts["files"][number];

/**
 * What was chosen for a file: as a side has it, or the text written. The text stays while a side's
 * version is looked at, and is there to come back to.
 */
export interface Choice {
  use: "source" | "target" | "text";
  text?: string | undefined;
}

export type Choices = ReadonlyMap<string, Choice>;

/** A side of the conflicts: how the page names it, how git's marks do, and what heads its text. */
export interface ConflictSide {
  name: string;
  mark: string;
  title: string;
}

export interface ConflictSides {
  source: ConflictSide;
  target: ConflictSide;
}

/** A choice holds for the three texts it was made on: a file changed since is chosen again. */
const keyOf = (file: ConflictFile) => `${file.path}\n${file.revision}`;

export const withChoice = (choices: Choices, file: ConflictFile, choice: Choice): Choices =>
  new Map(choices).set(keyOf(file), choice);

const isMarked = (choice: Choice | undefined, { source, target }: ConflictSides) =>
  choice?.use === "text" && hasConflictMarks(choice.text ?? "", source.mark, target.mark);

function isSettled(file: ConflictFile, choices: Choices, sides: ConflictSides) {
  const choice = choices.get(keyOf(file));
  return file.settles && choice !== undefined && !isMarked(choice, sides);
}

/** How many of the files are settled: all of them, and they can be saved. */
export const settledCount = (
  files: readonly ConflictFile[],
  choices: Choices,
  sides: ConflictSides,
) => files.filter((file) => isSettled(file, choices, sides)).length;

/** The choices as the API takes them, once every file has one. */
export const chosenFiles = (files: readonly ConflictFile[], choices: Choices) =>
  files.map((file) => {
    const { use, text = "" } = choices.get(keyOf(file))!;
    return use === "text" ? { path: file.path, content: text } : { path: file.path, keep: use };
  });

/** Where the texts of a file in conflict are read. */
export type ConflictTexts = (
  file: ConflictFile,
) => Pick<UseQueryOptions<MergeConflict, RepositoryError>, "queryKey" | "queryFn">;

/**
 * The files two sides both changed, one shown at a time with its two versions, and what to keep of
 * each: a side's, or a text. Those that are not the matter of one file are said apart.
 */
export function ConflictFiles({
  files,
  sides,
  choices,
  onChoose,
  texts,
  locked,
}: {
  files: readonly ConflictFile[];
  sides: ConflictSides;
  choices: Choices;
  onChoose: (file: ConflictFile, choice: Choice) => void;
  texts: ConflictTexts;
  locked: boolean;
}) {
  const { t } = useTranslation("repository");
  const [selected, setSelected] = useState<string>();
  const shown = files.find((file) => file.path === selected) ?? files[0];
  const elsewhere = files.filter((file) => !file.settles);
  const source = sides.source.name;
  const target = sides.target.name;

  const statusOf = (file: ConflictFile) => {
    const choice = choices.get(keyOf(file));
    if (!file.settles) return t("conflicts.status.elsewhere");
    if (choice === undefined) return t("conflicts.status.none");
    if (isMarked(choice, sides)) return t("conflicts.status.marks");
    if (choice.use === "text") return t("conflicts.status.text");
    const branch = sides[choice.use].name;
    return file[choice.use] === "absent"
      ? t("conflicts.status.deleted", { branch })
      : t("conflicts.status.kept", { branch });
  };
  const kindOf = (file: ConflictFile) =>
    file.source === "absent"
      ? t("conflicts.kind.deleted", { by: source, other: target })
      : file.target === "absent"
        ? t("conflicts.kind.deleted", { by: target, other: source })
        : file.base === "absent"
          ? t("conflicts.kind.added")
          : t("conflicts.kind.modified");

  return (
    <>
      <div className="grid min-h-0 flex-1 gap-4 md:grid-cols-[minmax(14rem,20rem)_minmax(0,1fr)]">
        <ul aria-label={t("conflicts.files")} className="flex min-h-0 flex-col gap-1 overflow-auto">
          {files.map((file) => (
            <li key={file.path}>
              <button
                type="button"
                aria-pressed={file.path === shown?.path}
                onClick={() => setSelected(file.path)}
                className={cn(
                  "flex w-full min-w-0 flex-col items-start rounded-lg border p-2 text-left",
                  file.path === shown?.path && "border-primary",
                )}
              >
                <span className="w-full truncate text-sm font-medium">{fileName(file.path)}</span>
                <span className="w-full truncate font-mono text-xs text-muted-foreground">
                  {folderOf(file.path) || t("conflicts.root")}
                </span>
                <span className="text-xs">{kindOf(file)}</span>
                <span
                  className={cn(
                    "text-xs font-medium",
                    isSettled(file, choices, sides) ? "text-status-completed" : "text-destructive",
                  )}
                >
                  {statusOf(file)}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {shown && (
          <ConflictPane
            key={keyOf(shown)}
            file={shown}
            sides={sides}
            texts={texts}
            choice={choices.get(keyOf(shown))}
            locked={locked}
            onChoose={(choice) => onChoose(shown, choice)}
          />
        )}
      </div>
      {elsewhere.length > 0 && (
        <p className="text-sm">
          {t("conflicts.elsewhere", {
            count: elsewhere.length,
            files: elsewhere.map((file) => file.path).join(", "),
          })}
        </p>
      )}
    </>
  );
}

/** One file: what to keep of it, over its two versions, or over the text to write. */
function ConflictPane({
  file,
  sides,
  texts: textsOf,
  choice,
  locked,
  onChoose,
}: {
  file: ConflictFile;
  sides: ConflictSides;
  texts: ConflictTexts;
  choice: Choice | undefined;
  locked: boolean;
  onChoose: (choice: Choice) => void;
}) {
  const { t } = useTranslation("repository");
  const title = useId();
  const { queryKey, queryFn } = textsOf(file);
  const read = useQuery({
    // Of the texts listed: a file that changed since is read again.
    queryKey: [...queryKey, file.revision],
    ...(queryFn === undefined ? {} : { queryFn }),
    staleTime: Infinity,
  });
  const texts = read.data;
  const written = choice?.use === "text" ? choice.text : undefined;
  const isText = file.source === "text" || file.target === "text";
  const keep = (side: "source" | "target") => ({
    value: side,
    label:
      file[side] === "absent"
        ? t("conflicts.deleteAs", { branch: sides[side].name })
        : t("conflicts.keep", { branch: sides[side].name }),
  });
  return (
    <section aria-labelledby={title} className="flex min-h-0 min-w-0 flex-col rounded-lg border">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <h3 id={title} className="min-w-0 flex-1 font-mono text-xs break-all">
          {file.path}
        </h3>
        {file.settles && (
          <Segmented<"source" | "target" | "text" | "">
            label={t("conflicts.choice", { path: file.path })}
            size="sm"
            value={choice?.use ?? ""}
            disabled={locked}
            options={[
              keep("source"),
              keep("target"),
              ...(isText && texts !== undefined
                ? [{ value: "text" as const, label: t("conflicts.write") }]
                : []),
            ]}
            onChange={(value) => {
              if (value === "" || texts === undefined) return;
              const text = choice?.text;
              onChoose({
                use: value,
                text:
                  value === "text"
                    ? (text ?? texts.merged ?? texts.source ?? texts.target ?? "")
                    : text,
              });
            }}
          />
        )}
      </div>
      {texts === undefined ? (
        read.isError ? (
          <div className="p-3 text-sm">
            <LoadError onRetry={() => void read.refetch()}>
              {t("conflicts.fileUnreadable", { reason: repositoryRefusal(read.error) })}
            </LoadError>
          </div>
        ) : (
          <p role="status" className="p-3 text-sm text-muted-foreground">
            {t("conflicts.reading")}
          </p>
        )
      ) : written !== undefined ? (
        <>
          <p className="border-b px-3 py-2 text-xs text-muted-foreground">
            {t("conflicts.writeHint", { source: sides.source.name, target: sides.target.name })}
          </p>
          <div className="h-[24rem] min-h-0">
            <Suspense
              fallback={
                <p role="status" className="p-3 text-sm text-muted-foreground">
                  {t("conflicts.editorLoading")}
                </p>
              }
            >
              <FileEditor
                text={written}
                language={languageOf(file.path)}
                readOnly={locked}
                labelledBy={title}
                onChange={(text) => onChoose({ use: "text", text })}
                onCursor={() => {}}
                onReady={(editor) => {
                  // On the first conflict: it opened at its top, the marks out of sight.
                  const line = written.split("\n").findIndex((text) => text.startsWith("<<<<<<< "));
                  if (line === -1) editor.focus();
                  else editor.goTo(line + 1);
                }}
              />
            </Suspense>
          </div>
        </>
      ) : (
        <div className="grid min-h-0 flex-1 overflow-auto lg:grid-cols-2 lg:divide-x">
          {(["source", "target"] as const).map((side) => (
            <Version
              key={side}
              title={sides[side].title}
              path={file.path}
              side={file[side]}
              before={texts.base}
              text={texts[side]}
            />
          ))}
        </div>
      )}
    </section>
  );
}

/** What a side made of the file, from the commit both come from. */
function Version({
  title,
  path,
  side,
  before,
  text,
}: {
  title: string;
  path: string;
  side: ConflictFile["source"];
  before: string | null;
  text: string | null;
}) {
  const { t } = useTranslation("repository");
  const id = useId();
  const from = before ?? "";
  // Made once per pair of texts: the React Compiler keeps it while they stay the same.
  const lines = text === null ? undefined : diffLines(from, text);
  return (
    <section aria-labelledby={id} className="min-w-0">
      <h4 id={id} className="border-b px-3 py-1.5 text-xs font-medium">
        {title}
      </h4>
      {side === "absent" ? (
        <p className="p-3 text-sm">{t("conflicts.deletedBy")}</p>
      ) : text === null ? (
        <p className="p-3 text-sm">{t("conflicts.binary")}</p>
      ) : lines ? (
        <div className="font-mono text-xs leading-5">
          <DiffTable path={path} compared={{ before: from, after: text }} lines={lines} />
        </div>
      ) : (
        <p className="p-3 text-sm">{t("conflicts.tooLarge")}</p>
      )}
    </section>
  );
}

/** Who signs a commit. */
export interface CommitAuthor {
  name: string;
  email: string;
}

export const isSigned = (author: CommitAuthor) =>
  author.name.trim() !== "" && author.email.trim() !== "";

/** Who signs the commit, asked where nobody said it yet. */
export function CommitAuthorFields({
  author,
  onChange,
}: {
  author: CommitAuthor;
  onChange: (author: CommitAuthor) => void;
}) {
  const { t } = useTranslation("repository");
  const id = useId();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field>
        <FieldLabel htmlFor={`${id}-name`}>{t("conflicts.author")}</FieldLabel>
        <Input
          id={`${id}-name`}
          value={author.name}
          autoComplete="name"
          onChange={(event) => onChange({ ...author, name: event.target.value })}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-email`}>{t("conflicts.email")}</FieldLabel>
        <Input
          id={`${id}-email`}
          type="email"
          value={author.email}
          autoComplete="email"
          onChange={(event) => onChange({ ...author, email: event.target.value })}
        />
      </Field>
    </div>
  );
}
