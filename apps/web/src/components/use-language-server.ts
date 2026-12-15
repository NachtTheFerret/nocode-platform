import { useQueries } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { getReadDraftQueryOptions } from "#src/api/generated/api";
import type { Drafts } from "#src/api/generated/api.schemas";
import { drafted } from "#src/components/index-with-drafts";
import { errorsCounted } from "#src/components/language-server";
import { type FileLanguage, languageOf } from "#src/lib/files";
import {
  LanguageServerClient,
  type LanguageServerStatus,
  languageServerUrl,
  ROOT,
} from "#src/lib/language-server";
import type { LanguageId } from "#src/lib/open-files";

/** The languages the language server reads, by the id the protocol gives them. */
export const LANGUAGE_IDS: Partial<Record<FileLanguage, LanguageId>> = {
  typescript: "typescript",
  tsx: "typescriptreact",
  javascript: "javascript",
  jsx: "javascriptreact",
};

/** What the status bar says of the language server, and whether « Reconnecter » is offered. */
export const STATUS_TEXT: Record<LanguageServerStatus, { text: string; reconnect: boolean }> = {
  connecting: { text: "TypeScript démarre…", reconnect: false },
  ready: { text: "TypeScript prêt", reconnect: false },
  "not-installed": {
    text: "TypeScript attend l'installation de la branche : lancez ses vérifications.",
    reconnect: true,
  },
  busy: {
    text: "Trop d'éditeurs ouverts sur ce projet : fermez-en un.",
    reconnect: true,
  },
  unavailable: { text: "TypeScript ne répond pas.", reconnect: true },
  closed: { text: "TypeScript s'est arrêté.", reconnect: true },
};

type Snapshot = { client: LanguageServerClient | null; status: LanguageServerStatus };

/**
 * The connection of an editor, outside React: an effect connects and disconnects it, the page
 * reads its client and status as they change.
 */
class Session {
  private snapshot: Snapshot = { client: null, status: "connecting" };
  private readonly listeners = new Set<() => void>();
  private stop: (() => void) | undefined;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly read = () => this.snapshot;

  private set(snapshot: Snapshot) {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }

  connect(url: string) {
    const client = new LanguageServerClient(url);
    this.stop = client.subscribe((status) => this.set({ client, status }));
    this.set({ client, status: client.status });
    return () => {
      this.stop?.();
      client.close();
      this.set({ client: null, status: "connecting" });
    };
  }
}

/**
 * The language server of a branch, from the first file of code the editor opens until it leaves
 * the branch: one TypeScript in the executor for every file of the branch.
 */
export function useLanguageServer(projectId: string, branch: string, wanted: boolean) {
  const [started, setStarted] = useState(wanted);
  if (wanted && !started) setStarted(true);
  const [attempt, setAttempt] = useState(0);
  const [session] = useState(() => new Session());
  const { client, status } = useSyncExternalStore(session.subscribe, session.read);

  useEffect(() => {
    if (!started) return undefined;
    return session.connect(languageServerUrl(projectId, branch));
  }, [session, projectId, branch, started, attempt]);

  return { client, status, reconnect: () => setAttempt((count) => count + 1) };
}

/**
 * Tells the language server of a branch the drafts of its code (K16), as they are listed and read:
 * it reads the other files in the folder of the branch, which has what is committed only. Nothing
 * is read while the server is not wanted (`client` null).
 *
 * A file counted with errors, then left for the one `shown`, is counted again as the drafts
 * change: an event created since may be the one it imports.
 */
export function useDraftsInServer(
  client: LanguageServerClient | null,
  projectId: string,
  branch: string,
  drafts: Drafts | undefined,
  counted: {
    shown: string | undefined;
    errors: ReadonlyMap<string, number>;
    onErrors: (path: string, errors: number) => void;
  },
) {
  const latest = useRef(counted);
  useEffect(() => {
    latest.current = counted;
  });
  const code = useMemo(
    () =>
      client === null
        ? []
        : (drafts?.drafts ?? []).flatMap((draft) => {
            const languageId = LANGUAGE_IDS[languageOf(draft.path)];
            return languageId && draft.encoding === "utf-8" ? [{ draft, languageId }] : [];
          }),
    [client, drafts],
  );
  const read = useQueries({
    queries: code.map(({ draft }) =>
      getReadDraftQueryOptions(
        projectId,
        { branch, path: draft.path },
        {
          query: {
            enabled: draft.kind !== "deleted",
            // As the pane of the file reads it: what it saves is set in the cache.
            staleTime: Number.POSITIVE_INFINITY,
            retry: false,
          },
        },
      ),
    ),
    combine: drafted,
  });
  const head = drafts?.head;
  useEffect(() => {
    if (!client || head === undefined) return;
    client.files.setDrafts(
      head,
      code.map(({ draft, languageId }, index) => ({
        uri: `${ROOT}${draft.path}`,
        languageId,
        text: draft.kind === "deleted" ? null : read[index]?.content,
      })),
    );
    if (client.status !== "ready") return;
    const { errors, shown } = latest.current;
    for (const { draft } of code) {
      if (draft.path === shown || !errors.has(draft.path)) continue;
      void errorsCounted(client, draft.path).then((count) => {
        // Shown since: its editor counts them.
        if (count === undefined || latest.current.shown === draft.path) return;
        latest.current.onErrors(draft.path, count);
      });
    }
  }, [client, head, code, read]);
}
