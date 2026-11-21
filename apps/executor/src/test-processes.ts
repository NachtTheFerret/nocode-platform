import { readFileSync } from "node:fs";

/** Whether a process runs: a zombie, which only waits for its parent to read its end, does not. */
export function alive(pid: number) {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
  } catch {
    // No /proc: the signal said it runs.
    return true;
  }
}
