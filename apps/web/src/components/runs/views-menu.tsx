import { Dialog } from "@base-ui/react/dialog";
import { Menu } from "@base-ui/react/menu";
import { newSavedViewSchema, saveViewSchema } from "@repo/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { Bookmark, Check, ChevronDown, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  createSavedView,
  deleteSavedView,
  getListSavedViewsQueryKey,
  saveView,
  useListSavedViews,
} from "#src/api/generated/api";
import type { SavedView } from "#src/api/generated/api.schemas";
import { errorMessage, FormError } from "#src/components/form";
import { StaleNotice, toolFailed } from "#src/components/load-state";
import { Button } from "#src/components/ui/button";
import { DialogShell } from "#src/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "#src/components/ui/field";
import { Input } from "#src/components/ui/input";
import { MenuPopup, MenuRoot, menuItem } from "#src/components/ui/menu";
import { i18n } from "#src/i18n/i18n";
import { isFiltered, queryText, type RunQuery } from "#src/lib/run-query";
import { statusOf } from "#src/lib/runs";

/** A query without its empty conditions: what a view keeps, and what tells two apart. */
export function keptOf(query: RunQuery) {
  return Object.fromEntries(
    Object.entries(query).filter(([, value]) => value !== undefined && value !== ""),
  ) as RunQuery;
}

/** Two queries ask the same: their conditions, whatever their order. */
const same = (a: RunQuery, b: RunQuery) => {
  const [left, right] = [keptOf(a), keptOf(b)];
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => left[key as keyof RunQuery] === right[key as keyof RunQuery])
  );
};

/** Why a view could not be saved: its name is taken, or what the API said. */
function saveFailure(failed: unknown) {
  return statusOf(failed) === 409
    ? i18n.t("runs:views.nameTaken")
    : i18n.t("runs:views.saveFailed", { why: errorMessage(failed as Error) });
}

/** Reads the views of the project again, once one changed. */
function useRefreshViews(projectId: string) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: getListSavedViewsQueryKey(projectId) });
}

/**
 * The views of the runs of the project (ADR 0018): a menu that applies one, saves the query of
 * the page under a name, and opens their list to rename or remove them. Shared by everyone who
 * opens the tool, in every environment of the project.
 */
export function ViewsMenu({
  projectId,
  query,
  onApply,
}: {
  projectId: string;
  query: RunQuery;
  onApply: (query: RunQuery) => void;
}) {
  const { t } = useTranslation(["runs", "common"]);
  const views = useListSavedViews(projectId, { query: { enabled: projectId !== "" } });
  const [saving, setSaving] = useState(false);
  const [managing, setManaging] = useState(false);
  const current = views.data?.views.find((view) => same(view.query, query));
  return (
    <>
      <MenuRoot>
        <Menu.Trigger
          render={<Button variant="outline" />}
          aria-label={current ? t("views.current", { name: current.name }) : t("views.title")}
        >
          <Bookmark aria-hidden />
          <span className="max-w-40 truncate">{current?.name ?? t("views.title")}</span>
          <ChevronDown aria-hidden className="text-muted-foreground" />
        </Menu.Trigger>
        <MenuPopup className="max-h-(--available-height) min-w-60 overflow-y-auto overscroll-contain">
          {/* The data first: a read again that fails keeps the views, said stale. */}
          <StaleNotice query={views} why={toolFailed()} className="px-2 py-1.5 text-xs">
            {t("views.stale")}
          </StaleNotice>
          {!views.data ? (
            <p role="status" className="px-2 py-1.5 text-xs text-muted-foreground">
              {views.isError ? t("views.loadFailed") : t("common:loading.default")}
            </p>
          ) : views.data.views.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">{t("views.none")}</p>
          ) : (
            views.data.views.map((view) => (
              <Menu.Item
                key={view.id}
                closeOnClick
                className={menuItem}
                onClick={() => onApply(keptOf(view.query))}
              >
                <span className="grid size-4 place-items-center">
                  {view.id === current?.id && <Check aria-hidden className="size-3.5" />}
                </span>
                <span className="min-w-0 truncate">{view.name}</span>
              </Menu.Item>
            ))
          )}
          <Menu.Separator className="my-1 h-px bg-border" />
          <Menu.Item
            closeOnClick
            disabled={!isFiltered(query) || current !== undefined}
            className={menuItem}
            onClick={() => setSaving(true)}
          >
            <span className="size-4" />
            {t("views.saveQueryMore")}
          </Menu.Item>
          <Menu.Item
            closeOnClick
            disabled={!views.data || views.data.views.length === 0}
            className={menuItem}
            onClick={() => setManaging(true)}
          >
            <span className="size-4" />
            {t("views.manage")}
          </Menu.Item>
        </MenuPopup>
      </MenuRoot>
      <SaveDialog open={saving} onOpenChange={setSaving} projectId={projectId} query={query} />
      <ManageDialog
        open={managing}
        onOpenChange={setManaging}
        projectId={projectId}
        views={views.data?.views ?? []}
      />
    </>
  );
}

/** Names the query of the page, and saves it. */
function SaveDialog({
  open,
  onOpenChange,
  projectId,
  query,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  query: RunQuery;
}) {
  const { t } = useTranslation(["runs", "common"]);
  const id = useId();
  const refresh = useRefreshViews(projectId);
  const [name, setName] = useState("");
  const [error, setError] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [sending, setSending] = useState(false);
  return (
    <DialogShell open={open} onOpenChange={onOpenChange} className="max-w-[27.5rem] p-5">
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          const parsed = newSavedViewSchema.safeParse({ name, query: keptOf(query) });
          if (!parsed.success) {
            setError(parsed.error.issues[0]?.message);
            return;
          }
          setError(undefined);
          setFailure(undefined);
          setSending(true);
          try {
            await createSavedView(projectId, parsed.data);
            await refresh();
            setName("");
            onOpenChange(false);
          } catch (failed) {
            setFailure(saveFailure(failed));
          } finally {
            setSending(false);
          }
        }}
      >
        <Dialog.Title className="text-base font-semibold">{t("views.saveQuery")}</Dialog.Title>
        <Dialog.Description className="font-mono text-xs break-words text-muted-foreground">
          {queryText(query)}
        </Dialog.Description>
        <Field data-invalid={error !== undefined}>
          <FieldLabel htmlFor={`${id}-name`}>{t("views.name")}</FieldLabel>
          <Input
            id={`${id}-name`}
            value={name}
            autoComplete="off"
            aria-invalid={error !== undefined}
            onChange={(event) => setName(event.target.value)}
          />
          {error !== undefined && <FieldError errors={[{ message: error }]} />}
        </Field>
        <p className="text-xs text-muted-foreground">{t("views.scope")}</p>
        <FormError message={failure} />
        <div className="flex justify-end gap-2">
          <Dialog.Close render={<Button type="button" variant="ghost" />}>
            {t("common:actions.cancel")}
          </Dialog.Close>
          <Button type="submit" disabled={sending}>
            {t("common:actions.save")}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}

/** The views of the project, each to rename or remove. */
function ManageDialog({
  open,
  onOpenChange,
  projectId,
  views,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  views: SavedView[];
}) {
  const { t } = useTranslation(["runs", "common"]);
  return (
    <DialogShell open={open} onOpenChange={onOpenChange} className="max-w-[32rem] p-5">
      <div className="flex flex-col gap-4">
        <Dialog.Title className="text-base font-semibold">{t("views.ofProject")}</Dialog.Title>
        <ul className="flex flex-col gap-3">
          {views.map((view) => (
            <ViewRow key={view.id} projectId={projectId} view={view} />
          ))}
        </ul>
        <div className="flex justify-end">
          <Dialog.Close render={<Button type="button" variant="ghost" />}>
            {t("common:actions.close")}
          </Dialog.Close>
        </div>
      </div>
    </DialogShell>
  );
}

function ViewRow({ projectId, view }: { projectId: string; view: SavedView }) {
  const { t } = useTranslation("runs");
  const id = useId();
  const refresh = useRefreshViews(projectId);
  const [name, setName] = useState(view.name);
  const [error, setError] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [sending, setSending] = useState(false);
  return (
    <li>
      <form
        noValidate
        aria-label={view.name}
        className="flex flex-col gap-1.5"
        onSubmit={async (event) => {
          event.preventDefault();
          // As the API reads it: a name, of 50 characters at most, said beside its field.
          const parsed = saveViewSchema.safeParse({ name });
          if (!parsed.success) {
            setError(parsed.error.issues[0]?.message);
            return;
          }
          setError(undefined);
          setFailure(undefined);
          setSending(true);
          try {
            await saveView(projectId, view.id, parsed.data);
            await refresh();
          } catch (failed) {
            setFailure(saveFailure(failed));
          } finally {
            setSending(false);
          }
        }}
      >
        <div className="flex items-end gap-2">
          <Field className="min-w-0 flex-1" data-invalid={error !== undefined}>
            <FieldLabel htmlFor={`${id}-name`} className="sr-only">
              {t("views.name")}
            </FieldLabel>
            <Input
              id={`${id}-name`}
              value={name}
              autoComplete="off"
              aria-invalid={error !== undefined}
              aria-describedby={error === undefined ? undefined : `${id}-error`}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Button
            type="submit"
            variant="outline"
            aria-label={t("views.renameNamed", { name: view.name })}
            disabled={sending || name.trim() === view.name}
          >
            {t("views.rename")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("views.deleteNamed", { name: view.name })}
            disabled={sending}
            onClick={async () => {
              setFailure(undefined);
              setSending(true);
              try {
                await deleteSavedView(projectId, view.id);
                await refresh();
              } catch (failed) {
                setFailure(t("views.deleteFailed", { why: errorMessage(failed as Error) }));
                setSending(false);
              }
            }}
          >
            <Trash2 aria-hidden />
          </Button>
        </div>
        {error !== undefined && <FieldError id={`${id}-error`} errors={[{ message: error }]} />}
        <p className="font-mono text-xs break-words text-muted-foreground">
          {queryText(keptOf(view.query))}
        </p>
        <FormError message={failure} />
      </form>
    </li>
  );
}
