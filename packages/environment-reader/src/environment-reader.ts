import {
  type AdminApp,
  adminEngineSchema,
  type ApplicationType,
  type EnvironmentHealth,
  type EnvironmentPlan,
  type EnvironmentProblem,
  servesAdmin,
  servesFeature,
} from "@repo/schemas";

import { type AdminReader, type AdminTarget, META_TTL_MS } from "./admin-reader";
import { EnvironmentError, RelayRefusal } from "./errors";
import { type ApplicationReading, healthOf, type RunsReading } from "./health";

/** How long a health is shared: the pages that ask it together, and its poll every 10 s. */
const HEALTH_TTL_MS = 5000;

/** An API that failed is tried after the others for this long. */
const FAILED_FOR_MS = 30_000;

/** The problems after which the runs are read through another API of the environment. */
const FALLBACK: ReadonlySet<EnvironmentProblem> = new Set([
  "unreachable",
  "refused",
  "closed",
  "incompatible",
  "failed",
  "blocked",
  "mismatch",
]);

/** An environment of a project. */
export type EnvironmentParams = { projectId: string; environmentId: string };

/** An application deployed in an environment, as the health and the reader of its runs see it. */
export interface Deployed {
  deploymentId: string;
  applicationId: string;
  slug: string;
  name: string;
  type: ApplicationType;
  url: string;
  /** An application of Dev, which the tool deploys on the machine of its executor. */
  dev?: boolean;
  /** For an API: where to call its admin API, its key opened; a key that does not open is an error. */
  target: () => Promise<AdminTarget>;
  /**
   * The last description the app gave, with when it was read; none before a first one. Read only
   * when the app does not give its own now.
   */
  kept: () => Promise<{ plan: AdminApp; readAt: Date } | null>;
}

export interface EnvironmentReaderOptions {
  /** The reader of the admin APIs, whose caches its callers share. */
  admin: AdminReader;
  /** What an environment deploys, in the order the applications were declared. */
  deployed: (params: EnvironmentParams) => Promise<Deployed[]>;
  /** Keeps the last description an app gave, while the deployment is still at `url`. */
  keepPlan?: (deploymentId: string, url: string, app: AdminApp) => Promise<void>;
  /**
   * Whether the test mode runs on an application deployed there: Local and Dev only (ADR 0020).
   * None by default.
   */
  testable?: (deployed: Deployed) => boolean;
}

/** The error of an API that answers as another application of the project. */
function mismatch(deployed: Deployed, self: string) {
  return new EnvironmentError(
    "mismatch",
    `${deployed.url} answers as the application ${self}, not as ${deployed.slug}: give the address of ${deployed.name}`,
  );
}

/**
 * The health of each environment, and the API that reads its runs (one list for the environment:
 * the APIs of a project share its database). The runs are read by the last API that read them,
 * another one when it fails, and never one where another application answers.
 */
export class EnvironmentReader {
  /** The API that last read the runs of each environment, by deployment. */
  private readonly readers = new Map<string, string>();
  /** When each API last failed to read them. */
  private readonly failedAt = new Map<string, number>();
  private readonly healths = new Map<string, { health: EnvironmentHealth; until: number }>();
  private readonly inflight = new Map<string, Promise<EnvironmentHealth>>();
  /**
   * The read of each description last kept, by deployment: its address and when the reader read
   * it. A description the reader still holds from that read is not kept again; past META_TTL_MS
   * the reader holds it no more, and it is forgotten (deployments removed or made again).
   */
  private readonly keptAt = new Map<string, { url: string; at: number }>();

  private readonly admin: AdminReader;
  private readonly deployed: EnvironmentReaderOptions["deployed"];
  private readonly keepPlan: EnvironmentReaderOptions["keepPlan"];
  private readonly testable: (deployed: Deployed) => boolean;

  constructor({ admin, deployed, keepPlan, testable = () => false }: EnvironmentReaderOptions) {
    this.admin = admin;
    this.deployed = deployed;
    this.keepPlan = keepPlan;
    this.testable = testable;
  }

  /** Forgets the readers, the failures, the healths and the descriptions kept: for the tests. */
  forget() {
    this.readers.clear();
    this.failedAt.clear();
    this.healths.clear();
    this.inflight.clear();
    this.keptAt.clear();
  }

  /**
   * Forgets the health of an environment, and the one being read: the next caller reads it
   * again, after its key changed. A read that started before writes nothing it would share.
   */
  forgetHealth(environmentId: string) {
    for (const map of [this.healths, this.inflight]) {
      for (const key of map.keys()) if (key.endsWith(` ${environmentId}`)) map.delete(key);
    }
  }

  /** The APIs of the environment, the last one that read its runs first, those that failed lately last. */
  private candidates(environmentId: string, deployed: Deployed[]) {
    const apis = deployed.filter((item) => servesAdmin(item));
    const reader = this.readers.get(environmentId);
    const now = Date.now();
    const failed = (item: Deployed) =>
      (this.failedAt.get(item.deploymentId) ?? 0) + FAILED_FOR_MS > now;
    return [
      ...apis.filter((item) => item.deploymentId === reader && !failed(item)),
      ...apis.filter((item) => item.deploymentId !== reader && !failed(item)),
      ...apis.filter(failed),
    ];
  }

  /**
   * Calls `read` with the API that reads the runs of the environment, the next one when it fails
   * as an environment fails. What a relayed route asks: its meta, workflows, engine, runs.
   */
  async read<T>(params: EnvironmentParams, read: (target: AdminTarget) => Promise<T>): Promise<T> {
    const deployed = await this.deployed(params);
    const candidates = this.candidates(params.environmentId, deployed);
    if (candidates.length === 0) {
      throw new RelayRefusal(404, "No API is deployed in this environment");
    }
    let last: unknown;
    for (const candidate of candidates) {
      const target = await candidate.target();
      try {
        // What its meta said lately: another application at this address never reads the runs.
        const self = this.admin.known(target)?.app?.id;
        if (self !== undefined && self !== candidate.slug) {
          throw mismatch(candidate, self);
        }
        const result = await read(target);
        this.readers.set(params.environmentId, candidate.deploymentId);
        this.failedAt.delete(candidate.deploymentId);
        return result;
      } catch (error) {
        if (!(error instanceof EnvironmentError) || !FALLBACK.has(error.problem)) {
          throw error;
        }
        this.failedAt.set(candidate.deploymentId, Date.now());
        last = error;
      }
    }
    throw last;
  }

  /**
   * Calls `write` once, with the API a read would use: found as a read finds it, by its meta, the
   * next API when one does not answer. The write itself goes to that API alone, never again to it
   * or another: one that did not answer may have been made, and sent again it would be made twice.
   */
  async write<T>(
    params: EnvironmentParams,
    write: (target: AdminTarget) => Promise<T>,
  ): Promise<T> {
    const target = await this.read(params, async (target) => {
      await this.admin.meta(target);
      return target;
    });
    return write(target);
  }

  /**
   * Calls `call` once with the admin API of one API of the environment, for what only that app
   * says: its own measures, its own log (revision 9). None such deployed is a 404; an app that
   * answers as another application of the project is a `mismatch`.
   */
  async application<T>(
    params: EnvironmentParams,
    applicationId: string,
    call: (target: AdminTarget) => Promise<T>,
  ): Promise<T> {
    return call(await this.targetOf(params, applicationId));
  }

  /**
   * Calls `call` once with the admin API of one API of the environment, for its test mode: what
   * it does happens in that app, its engine and its breakpoints, never in another one. Refused
   * where the test mode does not run (403), before the app is asked; an app that answers as
   * another application of the project is a `mismatch`. `guard`, the caller's own refusal,
   * comes after that 403 and before the app is asked anything.
   */
  async test<T>(
    params: EnvironmentParams,
    applicationId: string,
    call: (target: AdminTarget) => Promise<T>,
    guard?: () => Promise<void>,
  ): Promise<T> {
    return call(await this.targetOf(params, applicationId, { test: true, guard }));
  }

  /** The admin API of one API of the environment, once it said it is that app. */
  private async targetOf(
    params: EnvironmentParams,
    applicationId: string,
    { test = false, guard }: { test?: boolean; guard?: (() => Promise<void>) | undefined } = {},
  ): Promise<AdminTarget> {
    const deployed = (await this.deployed(params)).find(
      (item) => item.applicationId === applicationId,
    );
    if (!(deployed && servesAdmin(deployed))) {
      throw new RelayRefusal(404, "No API of this id is deployed in this environment");
    }
    if (test && !this.testable(deployed)) {
      throw new RelayRefusal(
        403,
        "The test mode runs on Local and Dev only: an app deployed by its developer is tested there itself",
      );
    }
    await guard?.();
    const target = await deployed.target();
    const self = (await this.admin.meta(target)).app?.id;
    if (self !== undefined && self !== deployed.slug) {
      throw mismatch(deployed, self);
    }
    return target;
  }

  /** The health of the environment, shared by the callers of the same 5 s. */
  async health(params: EnvironmentParams): Promise<EnvironmentHealth> {
    // By project too: one kept for its project is not the answer under another, whose route is a 404.
    const key = `${params.projectId} ${params.environmentId}`;
    const known = this.healths.get(key);
    if (known && known.until > Date.now()) {
      return known.health;
    }
    const pending = this.inflight.get(key);
    if (pending) {
      return pending;
    }
    const started: Promise<EnvironmentHealth> = this.compute(params)
      .then((health) => {
        // Unless forgotten meanwhile: what it read may no longer hold (another key).
        if (this.inflight.get(key) === started) {
          this.healths.set(key, { health, until: Date.now() + HEALTH_TTL_MS });
        }
        return health;
      })
      .finally(() => {
        if (this.inflight.get(key) === started) {
          this.inflight.delete(key);
        }
      });
    this.inflight.set(key, started);
    return started;
  }

  private async compute(params: EnvironmentParams): Promise<EnvironmentHealth> {
    const deployed = await this.deployed(params);
    const readings = await Promise.all(deployed.map((item) => this.reading(item)));
    const runs = await this.runs(params.environmentId, deployed, readings);
    return healthOf(
      new Date(),
      readings.map(({ reading }) => reading),
      runs,
    );
  }

  /** How one application answers: a web app by its page, an API by its meta and its description. */
  private async reading(item: Deployed): Promise<{
    item: Deployed;
    reading: ApplicationReading;
    target?: AdminTarget;
    revision?: number;
    /** Whether it serves the runs of the environment (ADR 0032): an API of another kind may not. */
    runs?: boolean;
  }> {
    const base = { applicationId: item.applicationId, self: null, revision: null, http: null };
    if (!servesAdmin(item)) {
      try {
        const { status } = await this.admin.probe(item.url);
        return {
          item,
          reading: {
            ...base,
            state: status < 400 ? "up" : "failed",
            ...(status < 400 ? {} : { message: `The page answered ${status}` }),
            http: { status },
            claims: null,
          },
        };
      } catch (error) {
        return { item, reading: { ...base, ...failure(error), claims: null } };
      }
    }
    try {
      const target = await item.target();
      const meta = await this.admin.meta(target);
      const self = meta.app?.id ?? null;
      const answered = {
        ...base,
        self,
        revision: meta.revision,
        features: meta.features,
        ...(typeof meta.commit === "string" ? { commit: meta.commit } : {}),
      };
      if (self !== null && self !== item.slug) {
        const error = mismatch(item, self);
        return {
          item,
          reading: { ...answered, state: "mismatch", message: error.message, claims: null },
        };
      }
      // Revision 12: how many processes of this app run, as wf.instances says.
      let instances: number | undefined;
      if (servesFeature(meta, "instances")) {
        try {
          const listed = await this.admin.instances(target);
          instances = listed.instances.filter(
            (instance) => instance.app === item.slug && instance.running,
          ).length;
        } catch (error) {
          if (!(error instanceof EnvironmentError)) {
            throw error;
          }
        }
      }
      let claims: ApplicationReading["claims"] | undefined;
      if (servesFeature(meta, "app")) {
        try {
          const { app, at } = await this.admin.app(target);
          claims = claimsOf(app);
          await this.keep(item, app, at);
        } catch (error) {
          if (!(error instanceof EnvironmentError)) {
            throw error;
          }
        }
      }
      return {
        item,
        target,
        revision: meta.revision,
        runs: servesFeature(meta, "runs"),
        reading: {
          ...answered,
          ...(instances === undefined ? {} : { instances }),
          state: "up",
          claims: claims ?? (await keptClaims(item)),
        },
      };
    } catch (error) {
      const failed = failure(error);
      return { item, reading: { ...base, ...failed, claims: await keptClaims(item) } };
    }
  }

  /**
   * Keeps the description an app gave, once for each time the reader read it: what it still
   * holds from that read (a minute) is not written again. Remembered once it is kept; a read the
   * reader no longer holds never comes back, and is forgotten then, as its cache forgets it.
   */
  private async keep(item: Deployed, app: AdminApp, at: Date) {
    if (!this.keepPlan) {
      return;
    }
    const known = this.keptAt.get(item.deploymentId);
    if (known?.url === item.url && known.at === at.getTime()) {
      return;
    }
    await this.keepPlan(item.deploymentId, item.url, app);
    const now = Date.now();
    for (const [deploymentId, read] of this.keptAt) {
      if (read.at + META_TTL_MS <= now) {
        this.keptAt.delete(deploymentId);
      }
    }
    this.keptAt.set(item.deploymentId, { url: item.url, at: at.getTime() });
  }

  /**
   * The runs of the environment, read by the API of the highest revision that answers as itself
   * and serves them, the last reader first among equals; the next one if it fails.
   */
  private async runs(
    environmentId: string,
    deployed: Deployed[],
    readings: Awaited<ReturnType<EnvironmentReader["reading"]>>[],
  ): Promise<RunsReading> {
    if (!deployed.some((item) => servesAdmin(item))) {
      return { state: "none" };
    }
    const reader = this.readers.get(environmentId);
    const candidates = readings
      .filter(
        (reading) =>
          reading.target !== undefined && reading.reading.state === "up" && reading.runs === true,
      )
      .toSorted(
        (a, b) =>
          (b.revision ?? 0) - (a.revision ?? 0) ||
          Number(b.item.deploymentId === reader) - Number(a.item.deploymentId === reader),
      );
    let message = "No API of the environment answers";
    for (const candidate of candidates) {
      const target = candidate.target!;
      try {
        const [read, engine] = await Promise.all([
          this.admin.workflows(target),
          this.admin
            .meta(target)
            .then((meta) =>
              servesFeature(meta, "engine")
                ? this.admin.get(target, "engine", adminEngineSchema)
                : null,
            ),
        ]);
        this.readers.set(environmentId, candidate.item.deploymentId);
        this.failedAt.delete(candidate.item.deploymentId);
        return { state: "up", applicationId: candidate.item.applicationId, ...read, engine };
      } catch (error) {
        if (!(error instanceof EnvironmentError)) {
          throw error;
        }
        this.failedAt.set(candidate.item.deploymentId, Date.now());
        message = error.message;
        // Its reading came from its meta of the last minute, which the reader holds; asked now, it
        // answers this. Said « up » beside runs that do not read (ECONNREFUSED), an API that
        // restarted made the page say both (first pass of the staging test of 2026-12-13).
        candidate.reading = { ...candidate.reading, state: error.problem, message: error.message };
      }
    }
    const failed = readings.find((reading) => reading.reading.message !== undefined);
    return {
      state: "unread",
      message: candidates.length > 0 ? message : (failed?.reading.message ?? message),
    };
  }

  /**
   * What each API of the environment says it runs: read now, else the description kept from its
   * last answer, else none, with the problem of the read.
   */
  async plan(params: EnvironmentParams): Promise<EnvironmentPlan> {
    const deployed = (await this.deployed(params)).filter((item) => servesAdmin(item));
    const applications = await Promise.all(
      deployed.map(async (item): Promise<EnvironmentPlan["applications"][number]> => {
        /** What was kept of the app, read now that it does not give its own. */
        const kept = async (problem: EnvironmentProblem) => {
          const stored = await item.kept();
          return {
            applicationId: item.applicationId,
            source: stored ? ("kept" as const) : ("none" as const),
            readAt: stored?.readAt.toISOString() ?? null,
            plan: stored?.plan ?? null,
            problem,
          };
        };
        try {
          const target = await item.target();
          const meta = await this.admin.meta(target);
          if (meta.app && meta.app.id !== item.slug) {
            return await kept("mismatch");
          }
          if (!servesFeature(meta, "app")) {
            return await kept("outdated");
          }
          const { app, at } = await this.admin.app(target);
          await this.keep(item, app, at);
          return {
            applicationId: item.applicationId,
            source: "live",
            readAt: at.toISOString(),
            plan: app,
          };
        } catch (error) {
          if (!(error instanceof EnvironmentError)) {
            throw error;
          }
          return kept(error.problem);
        }
      }),
    );
    return { applications };
  }
}

/** The workflows the description kept of an app says it runs; none before a first one. */
async function keptClaims(item: Deployed) {
  const kept = await item.kept();
  return kept ? claimsOf(kept.plan) : null;
}

/** The workflows a description says the app runs: durably, and in a request. */
function claimsOf(app: { workflows: { slug: string; inRequest: boolean }[] }) {
  return {
    durable: app.workflows.filter((workflow) => !workflow.inRequest).map((item) => item.slug),
    inRequest: app.workflows.filter((workflow) => workflow.inRequest).map((item) => item.slug),
  };
}

/** The state of an application whose call failed as an environment fails. */
function failure(error: unknown): { state: EnvironmentProblem; message: string } {
  if (error instanceof EnvironmentError) {
    return { state: error.problem, message: error.message };
  }
  throw error;
}
