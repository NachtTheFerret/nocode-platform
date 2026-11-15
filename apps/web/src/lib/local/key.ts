// The admin key of Local (ADR 0020): kept in this browser only, never sent to the server of the
// tool. One key for every application of the project, as `pnpm bootstrap` writes it.

const PREFIX = "nocode.local-key";

const listeners = new Set<() => void>();

function name(projectId: string, environmentId: string) {
  return `${PREFIX}.${projectId}.${environmentId}`;
}

/** The key this browser keeps for Local; none when it was never given, or storage is closed. */
export function localKey(projectId: string, environmentId: string): string | null {
  try {
    return window.localStorage.getItem(name(projectId, environmentId));
  } catch {
    return null;
  }
}

function changed() {
  for (const listener of listeners) listener();
}

/** Keeps the key in this browser. False when the browser refuses to keep anything. */
export function keepLocalKey(projectId: string, environmentId: string, key: string) {
  try {
    window.localStorage.setItem(name(projectId, environmentId), key);
  } catch {
    return false;
  }
  changed();
  return true;
}

/** Forgets the key: Local has to be linked again. */
export function forgetLocalKey(projectId: string, environmentId: string) {
  try {
    window.localStorage.removeItem(name(projectId, environmentId));
  } catch {
    // Nothing kept.
  }
  changed();
}

/** Listens to the keys given or forgotten, here or in another tab; the function returned stops. */
export function onLocalKeys(listener: () => void) {
  listeners.add(listener);
  const storage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(PREFIX)) listener();
  };
  window.addEventListener("storage", storage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", storage);
  };
}
