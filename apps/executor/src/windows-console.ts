import { closeSync, openSync } from "node:fs";

let attached: boolean | undefined;

/**
 * Whether the executor has a Windows console (a terminal's, or a hidden one), which the commands
 * it starts can share. Opening the console's output fails when there is none: the executor was
 * started detached, or as a service. Git for Windows asks the same way before it starts a
 * program. Asked once: Node never leaves its console nor takes another. Never elsewhere: there
 * is no console to share.
 */
export function hasConsole(): boolean {
  if (process.platform !== "win32") return false;
  if (attached === undefined) {
    try {
      // With `\\.\`: Node would take a bare `CONOUT$` for a file of the current folder.
      closeSync(openSync("\\\\.\\CONOUT$", "r+"));
      attached = true;
    } catch {
      attached = false;
    }
  }
  return attached;
}
