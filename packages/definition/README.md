# @repo/definition

The format of the definition of a no-code project: what the generator reads. It depends only on Zod,
so it also works in the browser. `docs/nocode/conception.md`, section 3, explains the choices.

A definition is a set of documents, one per element:

```
project.json
apps/api.json
data/orders.json
events/order.created.json
workflows/create-order.json
blocks/send-invoice.json
```

The full example is in `src/fixtures/boutique`.

```ts
import { parseDefinition, validateDefinition } from "@repo/definition";

const documents = { project, apps, tables, events, workflows, blocks };
validateDefinition(documents);
// [] if all is well, otherwise: [{ document: "workflows/create-order", path, code, message }]
parseDefinition(documents);
// { issues, definition }: definition, the documents read and typed, only if issues is empty
```

The validation has two stages. First the shape of each document (`invalid_document`), default values
included: a default has the type of its field (neither an object nor an array for a `json`) and stays
between its `min` and its `max`, that of an enum is one of its values, and a required column cannot
have `null` as its default (an input or a payload field can). Then the whole, once every shape is
right: references, `id`s, tables, events, the place of each operation, routes (two workflows of one
application do not answer the same method on the same path, `same_route`), and applications (a single
main one, each module listed by a single application and present in a document, different ports).
`parseDefinition` also returns the documents it read when there is no problem: the generator uses
them, and does not read them again. `servingApp(apps, module)` gives the application that serves a
module.

The generator has refusals of its own, which come from the code it writes: names already taken or
unusable, a route of the base, an event changed in an incompatible way, what an older version still
uses (see its README). A definition that is valid here can still be refused at generation.

The expressions (`{ "expr": "…" }`) are not parsed here: the generator reports the ones it cannot
read, and the `typecheck` of the generated project reports their type errors.

| File in `src/`      | Role                                                    |
| ------------------- | ------------------------------------------------------- |
| `documents.ts`      | The schemas of the documents                            |
| `steps.ts`          | The operations                                          |
| `fields.ts`         | The types of fields and the names                       |
| `values.ts`         | The values: literal, `ref`, `expr`                      |
| `validate.ts`       | The validation of a definition                          |
| `apps.ts`           | The applications, the modules they serve, the routes    |
| `check-workflow.ts` | The check of a workflow with the rest of the definition |
