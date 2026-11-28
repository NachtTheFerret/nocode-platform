import { Tabs } from "@base-ui/react/tabs";
import { namesAt } from "@repo/element-index";
import { useQueryClient } from "@tanstack/react-query";
import { FileCode, GitMerge, RefreshCw, Search, Undo2 } from "lucide-react";
import {
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  discardDraft,
  getListDraftsQueryKey,
  getReadDraftQueryKey,
  mergeDraft,
  saveDraft,
  useReadDraft,
  useReadElementIndex,
  useReadRepositoryFile,
} from "#src/api/generated/api";
import type { DraftsDraftsItem, Project } from "#src/api/generated/api.schemas";
import { ElementHeading, useElementFile, withKnownTrigger } from "#src/components/element-heading";
import type { Cursor, FileEditorHandle } from "#src/components/file-editor";
import { LoadError, Loading } from "#src/components/load-state";
import { AddPartDialog, type KnownEvent } from "#src/components/organigram/add-part-dialog";
import { Organigram } from "#src/components/organigram/organigram";
import { nodeId, undoesStep } from "#src/components/organigram/outline-words";
import type { ValuesContext } from "#src/components/organigram/part-values";
import { Pile } from "#src/components/organigram/pile";
import { StepDrawer } from "#src/components/organigram/step-drawer";
import { useVisualEdits } from "#src/components/organigram/use-visual-edits";
import {
  type DocumentationTargets,
  WorkflowDocumentation,
} from "#src/components/organigram/workflow-documentation";
import { WorkflowSettings } from "#src/components/organigram/workflow-settings";
import { repositoryRefusal } from "#src/components/repository-settings";
import { Button } from "#src/components/ui/button";
import { IconButton } from "#src/components/ui/icon-button";
import { Segmented } from "#src/components/ui/segmented";
import {
  LANGUAGE_IDS,
  STATUS_TEXT,
  type useLanguageServer,
} from "#src/components/use-language-server";
import { draftQueue } from "#src/lib/draft-queue";
import {
  type FileLanguage,
  fileName,
  folderOf,
  LANGUAGE_NAMES,
  languageOf,
  lineEndings,
  readOnlyReason,
} from "#src/lib/files";
import { countOf, plural, sizeOf } from "#src/lib/format";
import { setPreferences, usePreference } from "#src/lib/preferences";
import { cn } from "#src/lib/utils";

// The editor comes with the first file opened, in a chunk of its own.
const FileEditor = lazy(() => import("#src/components/file-editor"));

/** How long typing pauses before the draft is saved. */
const SAVE_DELAY_MS = 600;

type LanguageServer = ReturnType<typeof useLanguageServer>;

const notOn404 = (count: number, error: Error & { status?: number }) =>
  error.status !== undefined && error.status < 500 ? false : count < 3;

/**
 * A file of the branch in the editor, and its draft: what is typed is saved as a draft a moment
 * later, and on leaving the file, one save after the other (`draftQueue`); a draft the branch went
 * past is merged on demand.
 */
export function FilePane({
  project,
  branch,
  path,
  summary,
  discarded = 0,
  readOnlyBranch,
  languageServer,
  onOpen,
}: {
  project: Project;
  branch: string;
  path: string;
  /** Its draft, as the list of the drafts of the branch gives it; undefined without one. */
  summary: DraftsDraftsItem | undefined;
  /** How many times the Changements dialog gave its draft up: each time, it shows the file as read. */
  discarded?: number;
  /** Why the branch opens read only: protected. */
  readOnlyBranch?: string | undefined;
  /** The language server of the branch, for a file of code. */
  languageServer?: LanguageServer | undefined;
  /** Opens another file of the branch: the event that starts a workflow. */
  onOpen?: ((path: string) => void) | undefined;
}) {
  const queryClient = useQueryClient();
  const titleId = useId();
  const draftKey = useMemo(
    () => getReadDraftQueryKey(project.id, { branch, path }),
    [project.id, branch, path],
  );
  // A draft given up, here or in Changements: gone, though the list may still have it a moment.
  // Its read is not waited for again, so the editor stays, with its caret and its history.
  const [givenUp, setGivenUp] = useState(false);
  if (givenUp && summary === undefined) setGivenUp(false);
  const wantsDraft = summary !== undefined && !givenUp;
  const file = useReadRepositoryFile(
    project.id,
    { branch, path },
    { query: { staleTime: 30_000, retry: notOn404 } },
  );
  const draft = useReadDraft(
    project.id,
    { branch, path },
    {
      query: {
        enabled: wantsDraft,
        staleTime: Number.POSITIVE_INFINITY,
        retry: notOn404,
      },
    },
  );
  const [typed, setTyped] = useState<string>();
  // Why a merge or a give up failed; a save that failed says it through the queue.
  const [failure, setFailure] = useState<string>();
  const [merging, setMerging] = useState(false);
  const [merged, setMerged] = useState<string>();
  /** What is typed waits to be saved. */
  const [queued, setQueued] = useState(false);
  const [cursor, setCursor] = useState<Cursor>({ line: 1, column: 1 });
  const [queue] = useState(() => draftQueue(project.id, branch, path));
  const save = useSyncExternalStore(queue.subscribe, queue.read);
  const handle = useRef<FileEditorHandle | null>(null);
  const language = languageOf(path);
  const languageId = LANGUAGE_IDS[language];
  const readOnly = readOnlyBranch ?? readOnlyReason(path);

  const fileError = file.error as (Error & { status?: number }) | null;
  const draftError = draft.error as (Error & { status?: number }) | null;
  const added = summary?.kind === "added";
  const draftData = wantsDraft ? draft.data : undefined;
  // Where the draft starts from: the draft's own base, or the file as read.
  const base =
    draftData !== undefined
      ? { base: draftData.base, baseSha: draftData.baseSha }
      : file.data
        ? { base: file.data.commit, baseSha: file.data.sha }
        : undefined;
  const original = file.data?.encoding === "utf-8" ? (file.data.content ?? "") : undefined;
  const drafted = draftData === undefined ? undefined : draftData.content;
  const shown = typed ?? (drafted !== undefined ? drafted : original);
  // An element file says what it declares, read again from what it shows (ADR 0020); the index of
  // the branch names the event a trigger imports.
  const index = useReadElementIndex(project.id, { branch }, { query: { staleTime: 30_000 } });
  const read = useElementFile(path, shown);
  // Once per reading: the frames of the code are drawn again only when the outline changes.
  const elementFile = useMemo(
    () =>
      read && {
        ...read,
        elements: read.elements.map((element) => withKnownTrigger(element, index.data)),
      },
    [read, index.data],
  );
  const workflow = elementFile?.elements.find((element) => element.kind === "workflow");
  // Its edits name a workflow by its place among those of its file.
  const workflowIndex =
    elementFile && workflow
      ? elementFile.elements.filter((element) => element.kind === "workflow").indexOf(workflow)
      : -1;
  // A workflow shows its steps, its settings or its documentation (V2-workflow-reglages).
  const [tab, setTab] = useState<"steps" | "settings" | "documentation">("steps");
  const away = workflow !== undefined && tab !== "steps";
  const outline = useMemo(
    () =>
      elementFile && workflow ? { text: elementFile.text, nodes: workflow.outline } : undefined,
    [elementFile, workflow],
  );
  // A workflow opens in the view each person chose last: the organigramme by default (ADR 0019).
  const view = usePreference((preferences) => preferences.editorView);
  const organigram = workflow !== undefined && view === "organigram";
  const pile = workflow !== undefined && view === "pile";
  // The code stays mounted behind the two views that read it, with its caret and its history.
  const codeHidden = organigram || pile;
  // The part whose drawer is open, the part being added, and the edits they write (ADR 0019).
  const visual = useVisualEdits({
    projectId: project.id,
    branch,
    path,
    outline,
    editor: handle,
    readOnly,
    saveDetached: (text) => queue.save(latest.current.persist(text)),
  });
  const { chosen } = visual;
  // The fields of the event that starts it, for the trigger node: the index of the branch knows them.
  const startedBy = index.data?.elements.find(
    (element) =>
      element.kind === "event" &&
      workflow?.trigger.type === "event" &&
      element.name === workflow.trigger.event,
  );
  const triggerFields = startedBy?.kind === "event" ? startedBy.fields : undefined;
  // Shown again after the organigramme or the pile, the editor measures its height again: hidden,
  // it kept the lines it drew then, and the code stopped half way down.
  useEffect(() => {
    if (!codeHidden && !away) requestAnimationFrame(() => handle.current?.measure());
  }, [codeHidden, away]);
  const showCode = (line: number) => {
    visual.close();
    setPreferences({ editorView: "code" });
    // The editor stays mounted behind the organigramme: it only has to show, then move.
    requestAnimationFrame(() => handle.current?.goTo(line));
  };
  // The events of its application it can wait for or emit, as the file would import them: once
  // per index, not at each keystroke.
  const events = useMemo(() => {
    const appSource = /^(apps\/[^/]+\/src\/)/.exec(path)?.[1];
    return (index.data?.elements ?? [])
      .flatMap((element): KnownEvent[] =>
        element.kind === "event" &&
        element.name !== undefined &&
        element.declaredAs !== undefined &&
        appSource !== undefined &&
        element.path.startsWith(appSource)
          ? [
              {
                name: element.name,
                local: element.declaredAs,
                from: "#src/" + element.path.slice(appSource.length).replace(/\.ts$/, ""),
                fields: element.fields,
                path: element.path,
              },
            ]
          : [],
      )
      .toSorted((a, b) => a.name.localeCompare(b.name));
  }, [index.data, path]);

  // What the values of a part can refer to: the names of the file where it is, the fields of the
  // input and of the event it emits or waits for (V3-valeur).
  const values = useMemo<ValuesContext | undefined>(() => {
    if (!outline) return undefined;
    // By its name, as the index resolved it from its import: two events of the application
    // exported under the same local name are told apart.
    const fieldsOf = (event?: string) => events.find((known) => known.name === event)?.fields ?? [];
    return {
      namesAt: (offset) => namesAt(outline.text, offset),
      inputFields: triggerFields ?? [],
      eventFields: (node) =>
        node.kind === "emit" || node.kind === "wait" ? fieldsOf(node.event) : [],
    };
  }, [outline, events, triggerFields]);

  // What a link of the documentation can name: the workflows, routes and events of the branch.
  const targets = useMemo<DocumentationTargets>(() => {
    const elements = index.data?.elements ?? [];
    const workflows = elements.flatMap((element) =>
      element.kind === "workflow" && element.slug !== undefined
        ? [{ slug: element.slug, name: element.name, trigger: element.trigger }]
        : [],
    );
    return {
      // A workflow in several versions is one slug: linked once.
      workflows: [...new Map(workflows.map(({ slug, name }) => [slug, { slug, name }])).values()],
      routes: workflows.flatMap(({ slug, trigger }) =>
        trigger.type === "http" && trigger.method && trigger.path
          ? [{ method: trigger.method, path: trigger.path, slug }]
          : [],
      ),
      events: elements.flatMap((element) =>
        element.kind === "event" && element.name !== undefined ? [element.name] : [],
      ),
    };
  }, [index.data]);

  const refreshList = () =>
    void queryClient.invalidateQueries({ queryKey: getListDraftsQueryKey(project.id, { branch }) });

  /** The draft is gone from the server: the file shows as read, in the same editor. */
  const dropDraft = () => {
    setGivenUp(true);
    queryClient.removeQueries({ queryKey: draftKey });
  };

  /**
   * The write of a text, run by the queue: a save as a draft, or the draft given up when the text
   * is the file as read. It reads what is known when it runs, not when it was typed.
   */
  const persist = (text: string) => async () => {
    const now = latest.current;
    if (!now.base) return;
    const unchanged =
      now.original !== undefined && text === now.original && now.base.baseSha === now.fileSha;
    if (unchanged) {
      // Whether the list has the draft yet or not: a discard of no draft does no harm.
      await discardDraft(project.id, { branch, path });
      dropDraft();
    } else {
      const saved = await saveDraft(project.id, {
        branch,
        path,
        content: text,
        base: now.base.base,
        baseSha: now.base.baseSha,
      });
      queryClient.setQueryData(draftKey, saved);
      setGivenUp(false);
    }
    refreshList();
  };

  // What a write reads when it runs: the latest of each, not the one of the render that set it.
  const latest = useRef({ base, original, fileSha: file.data?.sha ?? null, persist });
  useEffect(() => {
    latest.current = { base, original, fileSha: file.data?.sha ?? null, persist };
  });

  // Typing waits a moment before it is saved; leaving the file saves what waits, through the
  // queue: after the save on its way.
  const pending = useRef<string | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      if (pending.current !== undefined) queue.save(latest.current.persist(pending.current));
    },
    [queue],
  );
  // Closing the tab while a save waits, or an edit on its way, asks first.
  const unsaved = queued || save.state === "saving" || visual.editing;
  useEffect(() => {
    if (!unsaved) return;
    const hold = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", hold);
    return () => window.removeEventListener("beforeunload", hold);
  }, [unsaved]);

  // The draft given up in Changements: what is typed, and waits, goes with it.
  const seenDiscards = useRef(discarded);
  useEffect(() => {
    if (seenDiscards.current === discarded) return;
    seenDiscards.current = discarded;
    clearTimeout(timer.current);
    pending.current = undefined;
    setQueued(false);
    setTyped(undefined);
    setMerged(undefined);
    setGivenUp(true);
    queryClient.removeQueries({ queryKey: draftKey });
  }, [discarded, queryClient, draftKey]);

  const onChange = (text: string) => {
    if (typed === undefined && text === shown) return;
    setTyped(text);
    setMerged(undefined);
    setFailure(undefined);
    pending.current = text;
    setQueued(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      pending.current = undefined;
      setQueued(false);
      queue.save(persist(text));
    }, SAVE_DELAY_MS);
  };

  const giveUp = async () => {
    clearTimeout(timer.current);
    pending.current = undefined;
    setQueued(false);
    setFailure(undefined);
    try {
      const ran = await queue.giveUp(async () => {
        await discardDraft(project.id, { branch, path });
        dropDraft();
        refreshList();
      });
      if (ran) {
        setTyped(undefined);
        setMerged(undefined);
      }
    } catch (error) {
      setFailure(repositoryRefusal(error));
    }
  };

  const merge = async () => {
    setMerging(true);
    setFailure(undefined);
    try {
      const result = await mergeDraft(project.id, { branch, path });
      queryClient.setQueryData(draftKey, result.draft);
      setGivenUp(false);
      setTyped(undefined);
      setMerged(
        result.deleted
          ? "Le fichier avait été supprimé sur la branche : votre brouillon le recrée."
          : result.conflicts > 0
            ? `${countOf(result.conflicts, "conflit")} à résoudre : gardez une version entre les marques <<<<<<< et >>>>>>>, puis effacez les marques.`
            : "Fusionné sans conflit avec le code de la branche.",
      );
      refreshList();
    } catch (error) {
      setFailure(repositoryRefusal(error));
    } finally {
      setMerging(false);
    }
  };

  // A draft the server has, or one on its way to it: not what a commit already took.
  const hasDraft = wantsDraft || queued || save.state === "saving";
  const header = (
    <div className="flex items-center gap-2 border-b py-1.5 pr-2 pl-4">
      <FileCode aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <h1 id={titleId} className="truncate text-sm font-semibold">
          {fileName(path)}
        </h1>
        <span className="truncate font-mono text-xs text-muted-foreground" title={path}>
          {folderOf(path) || "racine du dépôt"}
        </span>
        {elementFile?.elements.map((element) => (
          <ElementHeading key={`${element.kind}:${element.at.from}`} element={element} />
        ))}
      </div>
      {workflow !== undefined && !away && (
        <Segmented
          label="Vue du workflow"
          size="sm"
          value={view}
          options={[
            { value: "organigram", label: "Organigramme" },
            { value: "pile", label: "Pile" },
            { value: "code", label: "Code" },
          ]}
          onChange={(next) => setPreferences({ editorView: next })}
        />
      )}
      <p role="status" className="shrink-0 text-xs text-muted-foreground">
        {save.state === "saving"
          ? "Enregistrement…"
          : hasDraft
            ? save.state === "saved"
              ? "Brouillon enregistré"
              : "Brouillon"
            : ""}
      </p>
      {hasDraft && !readOnly && (
        <Button variant="ghost" size="sm" onClick={() => void giveUp()}>
          <Undo2 aria-hidden /> Abandonner le brouillon
        </Button>
      )}
      {shown !== undefined && shown !== null && !codeHidden && !away && (
        <IconButton
          label="Chercher dans le fichier"
          title="Chercher (Ctrl F dans le fichier)"
          onClick={() => handle.current?.search()}
        >
          <Search aria-hidden />
        </IconButton>
      )}
    </div>
  );

  const waiting = file.isPending || (wantsDraft && draft.isPending);
  if (waiting) {
    return (
      <>
        {header}
        <div className="p-6">
          <Loading>Lecture du fichier…</Loading>
        </div>
      </>
    );
  }
  // A draft the list has but that could not be read: never the file in its place, which a save
  // would write over the draft. A 404 is a draft gone meanwhile: the file as read is right.
  if (wantsDraft && draft.data === undefined && draftError?.status !== 404) {
    return (
      <>
        {header}
        <div className="p-6">
          <LoadError onRetry={() => draft.refetch()}>
            Le brouillon n'a pas pu se lire. {repositoryRefusal(draftError)}
          </LoadError>
        </div>
      </>
    );
  }
  // A draft opens without its file when the branch does not have it: added, or deleted since.
  const draftOnly = draftData !== undefined && (added || fileError?.status === 404);
  if (!file.data && !draftOnly) {
    return (
      <>
        {header}
        <div className="p-6">
          {fileError?.status === 404 ? (
            <p>Ce fichier n'existe pas sur la branche {branch}, ou plus.</p>
          ) : fileError?.status === 413 ? (
            <p>Ce fichier est trop gros pour l'éditeur : plus de 2 Mo.</p>
          ) : (
            <LoadError onRetry={() => void file.refetch()}>
              {repositoryRefusal(fileError)}
            </LoadError>
          )}
        </div>
      </>
    );
  }
  if (file.data?.encoding === "binary") {
    return (
      <>
        {header}
        <p className="p-6">
          Fichier binaire ({sizeOf(file.data.size)}) : il ne s'ouvre pas dans l'éditeur.
        </p>
      </>
    );
  }
  if (shown === null) {
    return (
      <>
        {header}
        <div className="flex flex-col items-start gap-3 p-6">
          <p>Ce fichier sera supprimé au prochain commit.</p>
          <Button variant="outline" size="sm" onClick={() => void giveUp()}>
            <Undo2 aria-hidden /> Garder le fichier
          </Button>
        </div>
      </>
    );
  }

  const text = shown ?? "";
  const notices: { key: string; tone: "info" | "warn"; content: ReactNode }[] = [];
  if (readOnly !== undefined) {
    notices.push({ key: "readonly", tone: "info", content: `Lecture seule : ${readOnly}.` });
  }
  const why = save.state === "failed" ? repositoryRefusal(save.error) : failure;
  if (why !== undefined) {
    notices.push({ key: "save", tone: "warn", content: `Brouillon non enregistré : ${why}` });
  }
  // What the list says of a draft given up no longer holds: nothing to merge, no conflicts.
  if (wantsDraft && summary.stale && typed === undefined && readOnlyBranch === undefined) {
    notices.push({
      key: "stale",
      tone: "warn",
      content: (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          Le code a changé sur la branche depuis votre brouillon : fusionnez-le avant de le
          commiter.
          <Button size="sm" variant="outline" disabled={merging} onClick={() => void merge()}>
            <GitMerge aria-hidden /> {merging ? "Fusion…" : "Fusionner"}
          </Button>
        </span>
      ),
    });
  } else if (wantsDraft && summary.conflicted && typed === undefined && merged === undefined) {
    notices.push({
      key: "conflicts",
      tone: "warn",
      content:
        "Conflits à résoudre : gardez une version entre les marques <<<<<<< et >>>>>>>, puis effacez les marques.",
    });
  }
  if (merged !== undefined) notices.push({ key: "merged", tone: "info", content: merged });
  // What the formatter said of an edit made with no drawer open: an addition at the end.
  if (visual.notice !== undefined && !(codeHidden && chosen)) {
    notices.push({ key: "format", tone: "warn", content: visual.notice });
  }
  for (const problem of elementFile?.problems ?? []) {
    notices.push({
      key: `element:${problem.code}:${problem.at?.from ?? 0}`,
      tone: "warn",
      content: problem.message,
    });
  }

  // The steps of a workflow, in its views or its code; the code of any other file.
  const steps = (
    <>
      {codeHidden && workflow && (
        <div className="relative min-h-0 flex-1">
          {organigram ? (
            <Organigram
              workflow={workflow}
              text={outline?.text}
              inputFields={triggerFields}
              drawerOpen={chosen !== undefined}
              selected={chosen ? nodeId(chosen) : undefined}
              onSelect={visual.choose}
            />
          ) : (
            <Pile
              workflow={workflow}
              text={outline?.text}
              inputFields={triggerFields}
              drawerOpen={chosen !== undefined}
              selected={chosen ? nodeId(chosen) : undefined}
              onSelect={visual.choose}
              onAddAtEnd={visual.addAtEnd}
            />
          )}
          {visual.adding && (
            <AddPartDialog
              open={visual.adding.open}
              onOpenChange={(open) => {
                if (!open) visual.stopAdding();
              }}
              where={visual.adding.where}
              events={events}
              waiting={visual.editing}
              onAdd={visual.submitAdd}
            />
          )}
          {chosen && workflow && (
            <StepDrawer
              key={visual.serial}
              node={chosen}
              undoing={undoesStep(workflow.outline, chosen)}
              onClose={visual.close}
              onShowCode={showCode}
              onEdit={visual.edit}
              onAdd={visual.add}
              busy={visual.editing}
              notice={visual.notice}
              readOnly={readOnly}
              values={values}
            />
          )}
        </div>
      )}
      <div
        className={cn(
          // No ceiling here: the editor takes the whole height of the pane (the shared look stops
          // a block of code at 32 rem, which cut the code half way down a tall screen).
          "min-h-0 flex-1 [--code-leading:1.5] [--code-max-h:none] [--code-size:0.8125rem]",
          codeHidden && "hidden",
        )}
      >
        <Suspense fallback={<Loading>Chargement de l'éditeur…</Loading>}>
          <FileEditor
            text={text}
            language={language}
            readOnly={readOnly !== undefined}
            labelledBy={titleId}
            languageServer={
              languageId && languageServer?.client
                ? { client: languageServer.client, path, languageId }
                : undefined
            }
            outline={outline}
            onChange={onChange}
            onCursor={setCursor}
            onReady={(ready) => {
              handle.current = ready;
            }}
          />
        </Suspense>
      </div>
      {!codeHidden && (
        <FileStatusBar
          text={text}
          language={language}
          languageServer={languageId ? languageServer : undefined}
          cursor={cursor}
          readAt={file.data?.commit}
          onReread={() => void file.refetch()}
        />
      )}
    </>
  );

  return (
    <>
      {header}
      {notices.map((notice) => (
        <div
          key={notice.key}
          className={
            notice.tone === "warn"
              ? "border-b border-status-waiting/40 bg-status-waiting/10 px-4 py-1.5 text-sm"
              : "border-b bg-muted/50 px-4 py-1.5 text-sm"
          }
        >
          {notice.content}
        </div>
      ))}
      {workflow ? (
        <Tabs.Root
          value={tab}
          onValueChange={(next) => setTab(next as typeof tab)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <Tabs.List
            aria-label="Parties du workflow"
            className="relative z-0 flex shrink-0 gap-1 overflow-x-auto border-b px-2"
            data-scroll=""
          >
            {(
              [
                ["steps", "Étapes"],
                ["settings", "Réglages"],
                ["documentation", "Documentation"],
              ] as const
            ).map(([value, label]) => (
              <Tabs.Tab
                key={value}
                value={value}
                className="relative flex shrink-0 items-center px-3 py-2 text-sm whitespace-nowrap text-muted-foreground transition-colors duration-fast ease-move outline-none hover:text-foreground focus-visible:inset-ring-2 focus-visible:inset-ring-ring data-[active]:text-foreground pointer-coarse:min-h-11"
              >
                {label}
              </Tabs.Tab>
            ))}
            <Tabs.Indicator className="absolute bottom-0 left-0 h-0.5 w-(--active-tab-width) translate-x-(--active-tab-left) rounded-full bg-primary transition-[translate,width] duration-base ease-move" />
          </Tabs.List>
          {/* The steps stay mounted behind the other tabs: the code keeps its caret and history. */}
          <Tabs.Panel
            value="steps"
            keepMounted
            className="flex min-h-0 flex-1 flex-col outline-none"
          >
            {steps}
          </Tabs.Panel>
          <Tabs.Panel
            value="settings"
            className="min-h-0 flex-1 overflow-auto outline-none"
            data-scroll=""
          >
            <WorkflowSettings
              workflow={workflow}
              index={workflowIndex}
              events={events}
              readOnly={readOnly}
              onEdit={visual.edit}
              onOpen={onOpen}
            />
          </Tabs.Panel>
          <Tabs.Panel value="documentation" className="flex min-h-0 flex-1 flex-col outline-none">
            <WorkflowDocumentation
              workflow={workflow}
              index={workflowIndex}
              targets={targets}
              readOnly={readOnly}
              onEdit={visual.edit}
            />
          </Tabs.Panel>
        </Tabs.Root>
      ) : (
        steps
      )}
    </>
  );
}

/** The bar under the editor: the language and its server, the line endings, the caret, the lines. */
function FileStatusBar({
  text,
  language,
  languageServer,
  cursor,
  readAt,
  onReread,
}: {
  text: string;
  language: FileLanguage;
  /** The language server, for a file of code only. */
  languageServer: LanguageServer | undefined;
  cursor: Cursor;
  /** The commit the file was read at: none for a file only its draft has. */
  readAt: string | undefined;
  onReread: () => void;
}) {
  // Counted once per text, not at each move of the caret.
  const { lines, endings } = useMemo(
    () => ({ lines: text.split("\n").length, endings: lineEndings(text) }),
    [text],
  );
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t px-4 py-1 font-mono text-xs text-muted-foreground">
      <span>{LANGUAGE_NAMES[language]}</span>
      {languageServer && (
        <span role="status" className="flex items-center gap-1 font-sans">
          <span>{STATUS_TEXT[languageServer.status].text}</span>
          {STATUS_TEXT[languageServer.status].reconnect && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-xs"
              onClick={languageServer.reconnect}
            >
              Reconnecter
            </Button>
          )}
        </span>
      )}
      <span>UTF-8 · {endings}</span>
      <span>
        Ln {cursor.line}, Col {cursor.column}
      </span>
      <span>
        {lines} {plural(lines, "ligne")}
      </span>
      {readAt !== undefined && (
        <span className="ml-auto" title={readAt}>
          lu à {readAt.slice(0, 7)}
        </span>
      )}
      <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={onReread}>
        <RefreshCw aria-hidden /> Relire
      </Button>
    </div>
  );
}
