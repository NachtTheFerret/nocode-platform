import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  adminEngineSchema,
  type EnvironmentHealth,
  type EnvironmentPlan,
  type EnvironmentProblem,
} from "@repo/schemas";

import { AdminClient, type AdminTarget, EnvironmentError } from "#src/projects/admin-client";
import { type ApplicationReading, healthOf, type RunsReading } from "#src/projects/health";
import { type Deployed, ProjectsService } from "#src/projects/projects.service";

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

type Params = { projectId: string; environmentId: string };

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
@Injectable()
export class EnvironmentHealthService {
  /** The API that last read the runs of each environment, by deployment. */
  private readonly readers = new Map<string, string>();
  /** When each API last failed to read them. */
  private readonly failedAt = new Map<string, number>();
  private readonly healths = new Map<string, { health: EnvironmentHealth; until: number }>();
  private readonly inflight = new Map<string, Promise<EnvironmentHealth>>();

  constructor(
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(AdminClient) private readonly admin: AdminClient,
  ) {}

  /** Forgets the readers, the failures and the healths: for the tests. */
  forget() {
    this.readers.clear();
    this.failedAt.clear();
    this.healths.clear();
    this.inflight.clear();
  }

  /** The APIs of the environment, the last one that read its runs first, those that failed lately last. */
  private candidates(environmentId: string, deployed: Deployed[]) {
    const apis = deployed.filter((item) => item.type === "api");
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
  async read<T>(params: Params, read: (target: AdminTarget) => Promise<T>): Promise<T> {
    const deployed = await this.projects.deployed(params);
    const candidates = this.candidates(params.environmentId, deployed);
    if (candidates.length === 0) {
      throw new NotFoundException("No API is deployed in this environment");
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

  /** The health of the environment, shared by the callers of the same 5 s. */
  async health(params: Params): Promise<EnvironmentHealth> {
    const known = this.healths.get(params.environmentId);
    if (known && known.until > Date.now()) {
      return known.health;
    }
    const pending = this.inflight.get(params.environmentId);
    if (pending) {
      return pending;
    }
    const started = this.compute(params)
      .then((health) => {
        this.healths.set(params.environmentId, { health, until: Date.now() + HEALTH_TTL_MS });
        return health;
      })
      .finally(() => {
        if (this.inflight.get(params.environmentId) === started) {
          this.inflight.delete(params.environmentId);
        }
      });
    this.inflight.set(params.environmentId, started);
    return started;
  }

  private async compute(params: Params): Promise<EnvironmentHealth> {
    const deployed = await this.projects.deployed(params);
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
  }> {
    const base = { applicationId: item.applicationId, self: null, revision: null, http: null };
    if (item.type === "web") {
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
    const kept = item.plan ? claimsOf(item.plan) : null;
    try {
      const target = await item.target();
      const meta = await this.admin.meta(target);
      const self = meta.app?.id ?? null;
      const answered = { ...base, self, revision: meta.revision };
      if (self !== null && self !== item.slug) {
        const error = mismatch(item, self);
        return {
          item,
          reading: { ...answered, state: "mismatch", message: error.message, claims: null },
        };
      }
      let claims = kept;
      if (meta.features.includes("app")) {
        try {
          const { app } = await this.admin.app(target);
          claims = claimsOf(app);
          await this.projects.keepPlan(item.deploymentId, item.url, app);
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
        reading: { ...answered, state: "up", claims },
      };
    } catch (error) {
      return { item, reading: { ...base, ...failure(error), claims: kept } };
    }
  }

  /**
   * The runs of the environment, read by the API of the highest revision that answers as itself,
   * the last reader first among equals; the next one if it fails.
   */
  private async runs(
    environmentId: string,
    deployed: Deployed[],
    readings: Awaited<ReturnType<EnvironmentHealthService["reading"]>>[],
  ): Promise<RunsReading> {
    if (!deployed.some((item) => item.type === "api")) {
      return { state: "none" };
    }
    const reader = this.readers.get(environmentId);
    const candidates = readings
      .filter((reading) => reading.target !== undefined && reading.reading.state === "up")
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
              meta.features.includes("engine")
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
  async plan(params: Params): Promise<EnvironmentPlan> {
    const deployed = (await this.projects.deployed(params)).filter((item) => item.type === "api");
    const applications = await Promise.all(
      deployed.map(async (item): Promise<EnvironmentPlan["applications"][number]> => {
        const kept = {
          applicationId: item.applicationId,
          source: item.plan ? ("kept" as const) : ("none" as const),
          readAt: item.planReadAt?.toISOString() ?? null,
          plan: item.plan,
        };
        try {
          const target = await item.target();
          const meta = await this.admin.meta(target);
          if (meta.app && meta.app.id !== item.slug) {
            return { ...kept, problem: "mismatch" };
          }
          if (!meta.features.includes("app")) {
            return { ...kept, problem: "outdated" };
          }
          const { app, at } = await this.admin.app(target);
          await this.projects.keepPlan(item.deploymentId, item.url, app);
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
          return { ...kept, problem: error.problem };
        }
      }),
    );
    return { applications };
  }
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
