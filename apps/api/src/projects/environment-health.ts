import { Inject, Injectable } from "@nestjs/common";
import {
  type AdminTarget,
  type EnvironmentParams,
  EnvironmentReader,
} from "@repo/environment-reader";

import { AdminClient, httpErrorOf } from "#src/projects/admin-client";
import { ProjectsService } from "#src/projects/projects.service";

/**
 * The health of each environment, and the API that reads its runs (EnvironmentReader), over what
 * the projects say each environment deploys, and the admin client's caches.
 */
@Injectable()
export class EnvironmentHealthService {
  private readonly reader: EnvironmentReader;

  constructor(
    @Inject(ProjectsService) projects: ProjectsService,
    @Inject(AdminClient) admin: AdminClient,
  ) {
    this.reader = new EnvironmentReader({
      admin: admin.reader,
      deployed: (params) => projects.deployed(params),
      keepPlan: (deploymentId, url, app) => projects.keepPlan(deploymentId, url, app),
      // Of the environments the platform calls, the test mode runs on Dev only (ADR 0020): Local
      // is the browser's, Staging and Production are tested as deployed.
      testable: (deployed) => deployed.dev === true,
    });
  }

  /** Forgets the readers, the failures and the healths: for the tests. */
  forget() {
    this.reader.forget();
  }

  /**
   * Forgets the health of an environment, and the one being read, once what it deploys changed
   * (another key, address, Dev): the next caller reads it again, never with the old ones.
   */
  forgetHealth(environmentId: string) {
    this.reader.forgetHealth(environmentId);
  }

  /**
   * Calls `read` with the API that reads the runs of the environment, the next one when it fails
   * as an environment fails. None deployed is a 404.
   */
  async read<T>(params: EnvironmentParams, read: (target: AdminTarget) => Promise<T>): Promise<T> {
    try {
      return await this.reader.read(params, read);
    } catch (error) {
      throw httpErrorOf(error);
    }
  }

  /**
   * Calls `write` once, with the API a read would use (EnvironmentReader.write): never sent again,
   * to it or another.
   */
  async write<T>(
    params: EnvironmentParams,
    write: (target: AdminTarget) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.reader.write(params, write);
    } catch (error) {
      throw httpErrorOf(error);
    }
  }

  /**
   * Calls `call` once with the admin API of one API of the environment, for what only it says:
   * its measures, its log (EnvironmentReader.application); none such deployed is a 404.
   */
  async application<T>(
    params: EnvironmentParams,
    applicationId: string,
    call: (target: AdminTarget) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.reader.application(params, applicationId, call);
    } catch (error) {
      throw httpErrorOf(error);
    }
  }

  /**
   * Calls `call` once with the admin API of one API of the environment, for its test mode
   * (EnvironmentReader.test): Dev only, 403 elsewhere; none such deployed is a 404.
   */
  async test<T>(
    params: EnvironmentParams,
    applicationId: string,
    call: (target: AdminTarget) => Promise<T>,
    guard?: () => Promise<void>,
  ): Promise<T> {
    try {
      return await this.reader.test(params, applicationId, call, guard);
    } catch (error) {
      throw httpErrorOf(error);
    }
  }

  /** The health of the environment, shared by the callers of the same 5 s. */
  health(params: EnvironmentParams) {
    return this.reader.health(params);
  }

  /** What each API of the environment says it runs: read now, else the description kept. */
  plan(params: EnvironmentParams) {
    return this.reader.plan(params);
  }
}
