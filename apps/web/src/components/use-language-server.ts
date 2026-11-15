import { useEffect, useState, useSyncExternalStore } from "react";

import type { FileLanguage } from "#src/lib/files";
import {
  LanguageServerClient,
  type LanguageServerStatus,
  languageServerUrl,
} from "#src/lib/language-server";

/** The languages the language server reads, by the id the protocol gives them. */
export const LANGUAGE_IDS: Partial<
  Record<FileLanguage, "typescript" | "typescriptreact" | "javascript" | "javascriptreact">
> = {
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
