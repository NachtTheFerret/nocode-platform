import type { MergeRequest } from "@repo/schemas";

/** A merge request at a host the tool mirrors (ADR 0029), with what comparing and merging need. */
export interface HostRequest {
  /** As the tool shows a merge request. */
  view: MergeRequest;
  /** Its branches in the repository, as git names them. */
  source: string;
  target: string;
  /** From a branch of another repository (a fork): the tool has not its branch. */
  fork: boolean;
}

/**
 * The merge requests of a repository at a host the tool mirrors (ADR 0029), asked with the token of
 * its remote: the host stays their reference, the tool keeps none of them.
 */
export interface HostRequests {
  /** The host's name, as messages say it: « GitHub ». */
  readonly name: string;
  /** The latest ones, the open first. */
  list(): Promise<MergeRequest[]>;
  /** 404 `not_found` when the host has none of that number. */
  get(number: number): Promise<HostRequest>;
  /** Opens one, by the token's account: the host names its author. */
  create(input: { title: string; source: string; target: string }): Promise<MergeRequest>;
  close(number: number): Promise<MergeRequest>;
  /**
   * Moves the target to the head of the source by the host's own fast-forward, for a host that has
   * one: without it, the tool pushes the target, and the host sees the request merged. Gives the
   * commit; 409 `host_refused` when its settings refuse it, `branch_moved` when the head moved.
   */
  fastForward?(number: number, head: string): Promise<string>;
  /**
   * Merges it by the host's own merge commit, on the head of the source the page read: its
   * protections and its checks apply. Gives the commit; 409 `branch_moved` when the head moved.
   */
  merge(number: number, head: string): Promise<string>;
}
