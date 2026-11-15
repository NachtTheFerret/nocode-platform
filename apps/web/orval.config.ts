import { defineConfig } from "orval";

export default defineConfig({
  api: {
    // Produced by the `openapi` task of @repo/api.
    input: "../api/openapi.json",
    output: {
      mode: "split",
      target: "src/api/generated/api.ts",
      client: "react-query",
      httpClient: "fetch",
      mock: true,
      clean: true,
      baseUrl: {
        runtime: "env.VITE_API_URL",
        imports: [{ name: "env", importPath: "#src/env" }],
      },
      override: {
        // Our fetch: it throws on what is not 2xx, and answers the routes of an environment the
        // browser reads (Local, ADR 0020) from the project on this machine.
        mutator: { path: "./src/api/fetch.ts", name: "apiFetch" },
        fetch: {
          // A response other than 2xx throws, so that TanStack Query reports it as an
          // error instead of handing it over as data. The hooks return the body.
          forceSuccessResponse: true,
          includeHttpResponseReturnType: false,
        },
      },
    },
  },
});
