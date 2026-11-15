import { timingSafeEqual } from "node:crypto";

import {
  type ArgumentsHost,
  Body,
  Catch,
  type CanActivate,
  Controller,
  Delete,
  type ExceptionFilter,
  type ExecutionContext,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Injectable,
  Logger,
  Param,
  Post,
  Put,
  Query,
  UseFilters,
  UseGuards,
} from "@nestjs/common";
import { z } from "zod";

import { CommandError } from "#src/command";
import { DevUnavailable } from "#src/dev-backends";
import { type AppEnv, ENV } from "#src/env";
import { InvalidRequest } from "#src/names";
import { Conflict, NotFound, RemoteFailure, TooLarge } from "#src/repository";
import { WorkspacesService } from "#src/workspaces.service";

/** Whether an Authorization header carries the secret, compared in constant time. */
export function hasSecret(header: string | undefined, secret: string) {
  const given = Buffer.from((header ?? "").replace(/^Bearer /, ""));
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Every action needs the secret shared with the API, as a bearer token. */
@Injectable()
export class SecretGuard implements CanActivate {
  constructor(@Inject(ENV) private readonly env: AppEnv) {}

  canActivate(context: ExecutionContext) {
    const secret = this.env.EXECUTOR_SECRET;
    if (!secret) {
      throw new HttpException({ title: "EXECUTOR_SECRET is not set: run pnpm bootstrap" }, 503);
    }
    const request = context.switchToHttp().getRequest<{ headers: { authorization?: string } }>();
    if (!hasSecret(request.headers.authorization, secret)) {
      throw new HttpException({ title: "Wrong or missing secret" }, 401);
    }
    return true;
  }
}

type ProblemResponse = {
  status(code: number): ProblemResponse;
  type(value: string): ProblemResponse;
  json(body: object): void;
};

/** The errors of the workspaces as problems: a status, a title, and what failed. */
@Catch()
export class WorkspaceErrors implements ExceptionFilter {
  private readonly logger = new Logger(WorkspaceErrors.name);

  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<ProblemResponse>();
    const problem = (status: number, title: string, extra: object = {}) =>
      response
        .status(status)
        .type("application/problem+json")
        .json({ ...extra, status, title });
    if (error instanceof HttpException) {
      // The validation errors keep their details.
      const body = error.getResponse();
      return typeof body === "string"
        ? problem(error.getStatus(), body)
        : problem(error.getStatus(), (body as { title?: string }).title ?? error.message, body);
    }
    if (error instanceof InvalidRequest) return problem(400, error.message);
    if (error instanceof NotFound) {
      return problem(404, error.message, error.code ? { code: error.code } : {});
    }
    if (error instanceof Conflict) return problem(409, error.message, { code: error.code });
    if (error instanceof TooLarge) return problem(413, error.message);
    if (error instanceof DevUnavailable) {
      return problem(503, error.message, { code: "dev_unavailable" });
    }
    if (error instanceof RemoteFailure)
      return problem(502, error.message, { reason: error.reason });
    if (error instanceof CommandError && error.reason === "timeout")
      return problem(504, error.message);
    this.logger.error(error);
    return problem(500, "Unexpected error");
  }
}

const remoteSchema = z.object({
  url: z.string().min(1).max(2048),
  token: z.string().min(1).max(4096).optional(),
});

const createSchema = z.object({
  defaultBranch: z.string().min(1).max(200),
  remote: remoteSchema.optional(),
});

const branchSchema = z.object({
  name: z.string().min(1).max(200),
  from: z.string().min(1).max(200),
  token: z.string().min(1).max(4096).optional(),
});

const readSchema = z.object({
  branch: z.string().min(1).max(200),
  path: z.string().max(1024).default(""),
});

const commitSchema = z.object({
  branch: z.string().min(1).max(200),
  parent: z.string().length(40).nullable(),
  message: z.string().trim().min(1).max(10_000),
  author: z.object({
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().min(3).max(320),
  }),
  changes: z
    .array(
      z.object({
        path: z.string().min(1).max(1024),
        content: z
          .string()
          .max(2 * 1024 * 1024)
          .nullable(),
      }),
    )
    .min(1)
    .max(1000),
  token: z.string().min(1).max(4096).optional(),
});

const statusSchema = z.object({
  branch: z.string().min(1).max(200),
  paths: z.array(z.string().min(1).max(1024)).max(1000),
});

const mergeSchema = z.object({
  branch: z.string().min(1).max(200),
  path: z.string().min(1).max(1024),
  base: z.string().length(40),
  content: z.string().max(2 * 1024 * 1024),
});

const jobSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("checks"), branch: z.string().min(1).max(200) }),
  // The migrations drizzle-kit writes, committed on the branch by the author given.
  z.object({
    kind: z.literal("migrations"),
    branch: z.string().min(1).max(200),
    name: z
      .string()
      .regex(/^[a-z0-9_-]{1,50}$/)
      .optional(),
    message: z.string().trim().min(1).max(10_000),
    author: z.object({
      name: z.string().trim().min(1).max(200),
      email: z.string().trim().min(3).max(320),
    }),
    token: z.string().min(1).max(4096).optional(),
  }),
]);
const jobsQuery = z.object({
  branch: z.string().min(1).max(200).optional(),
  kind: z.enum(["checks", "dev", "migrations"]).optional(),
});

const devSchema = z.object({
  branch: z.string().min(1).max(200),
  // Pushes the branch, when the repository lacks it and has a remote.
  token: z.string().min(1).max(4096).optional(),
  // An admin key as the generated APIs take it: visible ASCII, no space.
  apps: z
    .array(
      z.object({
        id: z.string().min(1).max(50),
        adminKey: z.string().regex(/^[!-~]{32,512}$/),
      }),
    )
    .max(12),
});

const tokenSchema = z.object({ token: z.string().min(1).max(4096).optional() });

/**
 * The closed list of actions the API may ask for a project's workspace. Nothing here runs a
 * command the API chooses: every action is a fixed sequence of git commands.
 */
@Controller("v1/projects/:projectId")
@UseGuards(SecretGuard)
@UseFilters(WorkspaceErrors)
export class WorkspacesController {
  constructor(private readonly workspaces: WorkspacesService) {}

  @Put("workspace")
  @HttpCode(201)
  createWorkspace(
    @Param("projectId") projectId: string,
    @Body({ schema: createSchema }) body: z.output<typeof createSchema>,
  ) {
    return this.workspaces.create(projectId, body);
  }

  @Get("workspace")
  describeWorkspace(@Param("projectId") projectId: string) {
    return this.workspaces.describe(projectId);
  }

  @Delete("workspace")
  @HttpCode(204)
  async deleteWorkspace(@Param("projectId") projectId: string) {
    await this.workspaces.delete(projectId);
  }

  @Post("branches")
  @HttpCode(201)
  createBranch(
    @Param("projectId") projectId: string,
    @Body({ schema: branchSchema }) body: z.output<typeof branchSchema>,
  ) {
    return this.workspaces.createBranch(projectId, body);
  }

  @Get("tree")
  readTree(
    @Param("projectId") projectId: string,
    @Query({ schema: readSchema }) query: z.output<typeof readSchema>,
  ) {
    return this.workspaces.tree(projectId, query.branch, query.path);
  }

  @Get("file")
  readFile(
    @Param("projectId") projectId: string,
    @Query({ schema: readSchema }) query: z.output<typeof readSchema>,
  ) {
    return this.workspaces.file(projectId, query.branch, query.path);
  }

  @Post("commits")
  @HttpCode(201)
  commit(
    @Param("projectId") projectId: string,
    @Body({ schema: commitSchema }) body: z.output<typeof commitSchema>,
  ) {
    return this.workspaces.commit(projectId, body);
  }

  /** The blob of each path at the head of a branch: which drafts the branch went past. */
  @Post("status")
  @HttpCode(200)
  readStatus(
    @Param("projectId") projectId: string,
    @Body({ schema: statusSchema }) body: z.output<typeof statusSchema>,
  ) {
    return this.workspaces.status(projectId, body);
  }

  /** A draft merged with the file at the head of its branch, conflicts marked. */
  @Post("merges")
  @HttpCode(200)
  merge(
    @Param("projectId") projectId: string,
    @Body({ schema: mergeSchema }) body: z.output<typeof mergeSchema>,
  ) {
    return this.workspaces.merge(projectId, body);
  }

  /**
   * Starts a job in the background, the checks or the migrations of a branch: 202, and the job
   * to follow.
   */
  @Post("jobs")
  @HttpCode(202)
  startJob(
    @Param("projectId") projectId: string,
    @Body({ schema: jobSchema }) body: z.output<typeof jobSchema>,
  ) {
    return body.kind === "checks"
      ? this.workspaces.startChecks(projectId, body)
      : this.workspaces.startMigrations(projectId, body);
  }

  /** The latest jobs of a project, of a branch if asked, the latest first. */
  @Get("jobs")
  listJobs(
    @Param("projectId") projectId: string,
    @Query({ schema: jobsQuery }) query: z.output<typeof jobsQuery>,
  ) {
    return this.workspaces.jobs(projectId, query.branch, query.kind);
  }

  @Get("jobs/:jobId")
  readJob(@Param("projectId") projectId: string, @Param("jobId") jobId: string) {
    return this.workspaces.job(projectId, jobId);
  }

  /**
   * Deploys the Dev of a project, its branch and the key of each application given: 202, the
   * port of each application, and the job to follow. Each deploy gives them all again.
   */
  @Put("dev")
  @HttpCode(202)
  deployDev(
    @Param("projectId") projectId: string,
    @Body({ schema: devSchema }) body: z.output<typeof devSchema>,
  ) {
    return this.workspaces.deployDev(projectId, body);
  }

  @Get("dev")
  describeDev(@Param("projectId") projectId: string) {
    return this.workspaces.describeDev(projectId);
  }

  /** Stops the Dev of a project and removes its folders, its database and its Valkey user. */
  @Delete("dev")
  @HttpCode(204)
  async deleteDev(@Param("projectId") projectId: string) {
    await this.workspaces.deleteDev(projectId);
  }

  @Post("fetch")
  @HttpCode(200)
  fetch(
    @Param("projectId") projectId: string,
    @Body({ schema: tokenSchema }) body: z.output<typeof tokenSchema>,
  ) {
    return this.workspaces.fetch(projectId, body.token);
  }

  @Put("remote")
  linkRemote(
    @Param("projectId") projectId: string,
    @Body({ schema: remoteSchema }) body: z.output<typeof remoteSchema>,
  ) {
    return this.workspaces.linkRemote(projectId, body);
  }
}
