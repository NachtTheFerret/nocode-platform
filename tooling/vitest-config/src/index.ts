import { testDatabaseUrl } from "@repo/vitest-config/database";
import { loadEnv } from "vite";
import { configDefaults, defineConfig } from "vitest/config";

/**
 * Config for the packages and apps tested against real services: the `.env`
 * files of `dir`, and the process environment, are exposed to the tests. The
 * databases they name (`DATABASE_URL`, `DATABASE_URL_RO`…) become those of the
 * tests, so that the tests never write in the data of the developer.
 */
export function defineNodeConfig(dir: string) {
  return defineConfig(({ mode }) => {
    const env = loadEnv(mode, dir, "");
    for (const [key, value] of Object.entries(env)) {
      if (key.startsWith("DATABASE_URL") && value) {
        env[key] = testDatabaseUrl(value);
      }
    }
    // What a build writes is no test: the API ships the base of the generator, tests included.
    // Nor are the projects a local executor checks out in its workspaces, tests included.
    return {
      test: {
        env,
        exclude: [...configDefaults.exclude, "dist/**", ".workspaces/**"],
        // Vitest allows .only outside CI, and the full check runs here: a stray .only would run
        // its file alone, green. The lint refuses it too; this is for a run without the lint.
        allowOnly: false,
      },
    };
  });
}
