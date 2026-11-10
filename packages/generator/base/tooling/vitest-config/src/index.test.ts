import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { defineNodeConfig } from "./index";

describe("defineNodeConfig", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("points every DATABASE_URL*, of the .env or of the process, at the database of the tests", () => {
    const dir = mkdtempSync(join(tmpdir(), "vitest-config-"));
    // Names no shell sets: a variable of the process wins over the .env.
    writeFileSync(
      join(dir, ".env"),
      [
        "DATABASE_URL_PROBE=postgres://app_rw:secret@localhost:5432/app",
        "DATABASE_URL_PROBE_RO=postgres://app_ro:secret@localhost:5432/app",
      ].join("\n"),
    );
    vi.stubEnv("DATABASE_URL_PROBE_ENV", "postgres://app_rw:secret@localhost:5432/app");

    try {
      const config = defineNodeConfig(dir)({ mode: "test", command: "serve" });

      expect(config.test?.env).toMatchObject({
        DATABASE_URL_PROBE: "postgres://app_rw:secret@localhost:5432/app_test",
        DATABASE_URL_PROBE_RO: "postgres://app_ro:secret@localhost:5432/app_test",
        DATABASE_URL_PROBE_ENV: "postgres://app_rw:secret@localhost:5432/app_test",
      });
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
