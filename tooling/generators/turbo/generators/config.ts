// Loaded by `turbo gen`, which cannot load ESM dependencies: keep imports type-only.
import type { PlopTypes } from "@turbo/gen";

function copy(template: string, destination: string): PlopTypes.ActionType {
  return {
    type: "addMany",
    destination: `{{ turbo.paths.root }}/${destination}`,
    base: `templates/${template}`,
    templateFiles: `templates/${template}/**`,
    globOptions: { dot: true },
  };
}

/**
 * The Dockerfile of the app `from` of the template, for the new app: one file per kind of app
 * to keep up to date, versions included. Nest apps also expose their own port.
 */
function dockerfile(from: string): PlopTypes.ActionType {
  return {
    type: "add",
    path: "{{ turbo.paths.root }}/apps/{{ name }}/Dockerfile",
    templateFile: `../../../../apps/${from}/Dockerfile`,
    transform: (text: string, data: { name: string; port: string }) =>
      text
        .replaceAll(`@repo/${from}`, `@repo/${data.name}`)
        .replaceAll(`apps/${from}/`, `apps/${data.name}/`)
        .replace(/^EXPOSE 3000$/m, `EXPOSE ${data.port}`),
  };
}

const name: PlopTypes.PromptQuestion = {
  type: "input",
  name: "name",
  message: "Name, without the @repo/ scope:",
  validate: (input: string) =>
    /^[a-z][a-z0-9-]*$/.test(input) || "Lowercase letters, digits and dashes",
};

const port: PlopTypes.PromptQuestion = {
  type: "input",
  name: "port",
  message: "Port:",
  validate: (input: string) => /^\d+$/.test(input) || "A number",
};

const done = "Run pnpm install and pnpm bootstrap, then see the README of the new workspace.";

export default function generators(plop: PlopTypes.NodePlopAPI): void {
  plop.setHelper("isNode", (runtime: string) => runtime === "node");

  plop.setGenerator("package", {
    description: "Just-in-Time package in packages/",
    prompts: [
      name,
      {
        type: "list",
        name: "runtime",
        message: "Where does it run?",
        choices: ["node", "universal"],
      },
    ],
    actions: [copy("package", "packages/{{ name }}"), done],
  });

  plop.setGenerator("nest-app", {
    description: "NestJS app in apps/: Rspack, Vitest, env, Pino, health, Dockerfile",
    prompts: [name, port],
    actions: [copy("nest-app", "apps/{{ name }}"), dockerfile("api"), done],
  });

  plop.setGenerator("vite-app", {
    description: "React SPA in apps/: Vite, TanStack Router and Query, Tailwind, Caddy",
    prompts: [name, port],
    actions: [copy("vite-app", "apps/{{ name }}"), dockerfile("web"), done],
  });
}
