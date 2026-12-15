# Working on the code yourself

A project is a TypeScript monorepo like any other. The tool reads it, and never needs to be the one
who wrote it.

## Run it

You need Node 26, pnpm 12 and Docker.

```bash
pnpm install
pnpm bootstrap
pnpm dev
```

`pnpm bootstrap` writes the `.env` files with passwords of their own, starts PostgreSQL and Valkey in
Docker and applies the migrations. Run it again at any time: it keeps what exists. The other days,
`pnpm infra:up` then `pnpm dev` are enough.

PostgreSQL uses port 5432 and Valkey 6379: run `pnpm infra:down` in one project before starting
another.

Each API serves its OpenAPI documentation at `/docs`.

## Where things are

| Folder              | Content                                                   |
| ------------------- | --------------------------------------------------------- |
| `apps/<app>`        | The applications: a folder per module, with its workflows |
| `packages/db`       | The tables (`src/tables`), their migrations, the seed     |
| `packages/workflow` | The workflow engine                                       |
| `packages/<module>` | What several APIs share                                   |

## Conventions

The tool knows an element by the end of its file name: `.workflow.ts`, `.function.ts`, `.event.ts`,
`.table.ts`. A workflow, a function or an event must also be declared in a `*.module.ts`, and a table
exported by `packages/db/src/schema.ts`. The editor does it for what it creates, and the Problems
panel points out what is missing.

## A workflow in code

```ts
@Workflow({
  slug: "ship-order",
  trigger: { type: "event", event: orderPaid.name },
  input: orderPaid.schema,
})
export class ShipOrder {
  async run(input: z.output<typeof orderPaid.schema>) {
    await this.label(input.orderId);
    await sleep("1h", { key: "coolDown" });
    return waitFor(orderDelivered, { match: { orderId: input.orderId }, timeout: "7d" });
  }

  @Step({ attempts: 3, backoff: "1s" })
  async label(orderId: number) {
    return print(orderId, stepInfo().idempotencyKey);
  }
}
```

`packages/workflow/README.md`, in your project, documents every part.

## Before you push

```bash
pnpm format:check
pnpm turbo run lint typecheck test build
```

The starter repository has a GitHub workflow that runs the same checks.

## Logs and traces

Each API writes one line of JSON per log, with the identifier of its trace. To send traces and logs
to an OpenTelemetry collector, set `OTEL_EXPORTER_OTLP_ENDPOINT` in its `.env`.

## Leaving the tool

Keep the repository and delete the project in the tool. Nothing in your applications calls it. The
admin API, in `apps/<app>/src/admin`, stays closed without an `ADMIN_API_KEY`; you can delete it.
