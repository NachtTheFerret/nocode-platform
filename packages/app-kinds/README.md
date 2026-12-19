# @repo/app-kinds

The kinds of application the platform knows (ADR 0032): how a folder of `apps/` is recognised,
the family it belongs to (an API or a web app) and what it can do. Browser-safe, no dependency.

```ts
import { detectKind, servesAdmin } from "@repo/app-kinds";

detectKind("package.json", new Set(["@nestjs/core", "@repo/workflow"]))?.id; // "nestjs"
servesAdmin({ type: "web" }); // false: the platform only asks its address whether it answers
```

Code elsewhere asks what an application can do (`familyCan`, `servesAdmin`), never which framework
it is. A new kind is one more entry in `APP_KINDS`.
