import { randomUUID } from "node:crypto";

/** What a job does, step after step: the folder of the branch, its install, its checks. */
export type StepName = "checkout" | "install" | "checks";

export interface JobStep {
  name: StepName;
  status: "pending" | "running" | "passed" | "failed" | "skipped";
  startedAt: string | null;
  endedAt: string | null;
  exitCode: number | null;
  /** The end of what it wrote: enough to see why it failed. */
  output: string;
}

export interface Job {
  id: string;
  kind: "checks";
  branch: string;
  /** The commit it checks out; null until it is read. */
  commit: string | null;
  status: "queued" | "running" | "passed" | "failed";
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  steps: JobStep[];
}

/** The most of a step's output a job keeps: its end, where the errors are. */
export const OUTPUT_TAIL = 64 * 1024;

/** The jobs a project keeps, the latest first. */
export const JOBS_KEPT = 20;

export function tail(text: string, size = OUTPUT_TAIL) {
  return text.length <= size ? text : `…\n${text.slice(text.length - size)}`;
}

export function newJob(branch: string): Job {
  const step = (name: StepName): JobStep => ({
    name,
    status: "pending",
    startedAt: null,
    endedAt: null,
    exitCode: null,
    output: "",
  });
  return {
    id: randomUUID(),
    kind: "checks",
    branch,
    commit: null,
    status: "queued",
    createdAt: new Date().toISOString(),
    startedAt: null,
    endedAt: null,
    steps: [step("checkout"), step("install"), step("checks")],
  };
}

/** The jobs of each project, in memory: a restart forgets them, and the next commit runs one. */
export class JobBoard {
  private readonly jobs = new Map<string, Job[]>();

  add(projectId: string, job: Job) {
    const list = [job, ...(this.jobs.get(projectId) ?? [])].slice(0, JOBS_KEPT);
    this.jobs.set(projectId, list);
    return job;
  }

  list(projectId: string, branch?: string) {
    const list = this.jobs.get(projectId) ?? [];
    return branch === undefined ? list : list.filter((job) => job.branch === branch);
  }

  get(projectId: string, id: string) {
    return this.jobs.get(projectId)?.find((job) => job.id === id);
  }

  forget(projectId: string) {
    this.jobs.delete(projectId);
  }
}
