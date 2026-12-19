// The drawer of a part writes its settings in the code (ADR 0019, revised 2026-11-25): the writer
// changes the text where the part is, the API formats the file as its project does, and the
// editor takes it as typing: the views read it again, the draft is saved, Ctrl Z takes it back.
import "./styles.css";
import * as elementIndex from "@repo/element-index";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { page as browser, type Locator, userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
import {
  carry,
  moveEdit,
  throughChanges,
  throughFormat,
  throughText,
} from "#src/components/organigram/use-visual-edits";
import { getPreferences, setPreferences } from "#src/lib/preferences";
import { linkedRepository, project } from "#src/test-fixtures";
import { confirmGiveUp, giveUpDraft, mockApi, renderApp } from "#src/testing";

// The writer as it is, each of its functions a spy: a test makes it throw once.
vi.mock("@repo/element-index", { spy: true });

const HEAD = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const repository: Repository = {
  ...linkedRepository,
  workspace: { defaultBranch: "main", branches: [{ name: "main", head: HEAD }] },
};

const SHIP_ORDER = "apps/api/src/orders/workflows/ship-order.workflow.ts";
const TEXT = `import { emit, group, rollback, sleep, Step } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";

@Workflow({ slug: "ship-order", trigger: { type: "manual" } })
export class ShipOrderWorkflow {
  async run(input: { order_id: string }) {
    await group("shipping", async () => {
      try {
        await this.label();
        await sleep("1h", { key: "cool_down" });
      } catch {
        await rollback();
        await emit("shipping.failed", { order_id: input.order_id });
      }
    });
    if (input.order_id === "") {
      throw new WorkflowError(400, "No order");
    }
  }

  @Step({ attempts: 3 })
  async label() {
    return httpRequest({ method: "POST", url: "https://carrier.example/labels" });
  }
}
`;

/**
 * A workflow that answers, with two steps of no settings, settings written as code (a constant,
 * milliseconds, a template), and a step that undoes another.
 */
const REFUND_ORDER = "apps/api/src/orders/workflows/refund-order.workflow.ts";
const REFUND = `import { Step, waitFor } from "@repo/workflow";
import { orderShippedEvent } from "#src/orders/events/order-shipped.event";

const MAX = 4;

@Workflow({ slug: "refund-order", trigger: { type: "manual" } })
export class RefundOrderWorkflow {
  async run(input: { order_id: string }) {
    await this.check();
    await this.refund();
    await this.notify();
    await waitFor(orderShippedEvent, { key: "shipped", timeout: 60000 });
    if (input.order_id === "") {
      throw new WorkflowError(404, \`Order \${input.order_id} not found\`);
    }
    return { refunded: true };
  }

  @Step()
  async check() {}

  @Step({ attempts: MAX, undo: "cancelRefund" })
  async refund() {}

  @Step({ attempts: 5 })
  async cancelRefund() {}

  @Step()
  async notify() {}
}
`;

/**
 * A workflow an event starts, whose input has fields: a condition that calls a step, a method
 * written as a variable, and options written as a variable.
 */
const WATCH_ORDER = "apps/api/src/orders/workflows/watch-order.workflow.ts";
const WATCH = `import { emit, Step } from "@repo/workflow";
import { httpRequest } from "@repo/workflow/runtime";

const options = { url: "https://carrier.example/labels" };
const verb = "POST";

@Workflow({ slug: "watch-order", trigger: { type: "event", event: "order.shipped" } })
export class WatchOrderWorkflow {
  async run(input: { order_id: string }) {
    if (await this.paid()) {
      await emit("order.watched", { order_id: input.order_id });
    }
    await this.post();
    await this.send();
  }

  @Step()
  async paid() {
    return true;
  }

  @Step()
  async post() {
    return httpRequest({ method: verb, url: "https://carrier.example/a" });
  }

  @Step()
  async send() {
    return httpRequest(options);
  }
}
`;

/** A workflow with a block of code: statements that are no part. */
const COUNT_ORDER = "apps/api/src/orders/workflows/count-order.workflow.ts";
const COUNT = `import { Step } from "@repo/workflow";

@Workflow({ slug: "count-order", trigger: { type: "manual" } })
export class CountOrderWorkflow {
  async run(input: { items: { quantity: number }[] }) {
    let total = 0;
    for (const item of input.items) {
      total += item.quantity;
    }
    await this.report();
  }

  @Step()
  async report() {}
}
`;
/** The code of its block, as its drawer shows it. */
const COUNT_CODE = `let total = 0;
for (const item of input.items) {
  total += item.quantity;
}`;

/** What the formatter of the tests adds, once: the formatted text is not the writer's. */
const FORMATTED = "// formatted\n";

/** SHIP_ORDER as typed in the Code view: the formatter changes it near its top and its end. */
const UNTIDY = TEXT.replace("import {", "import  {");

/** What the fake API saw: the files it formatted, the drafts it saved. */
const formats: string[] = [];
const saves: string[] = [];
let formatter: "up" | "down" | "invalid" = "up";
/** A format held until the test lets it go: an edit on its way. */
let gate: { promise: Promise<void>; release: () => void } | undefined;
let formatRequests = 0;
/** The text of SHIP_ORDER the API serves. */
let shipOrder = TEXT;
/** A workflow an event of its application starts, its input that event's schema. */
const PAY_ORDER = "apps/api/src/orders/workflows/pay-order.workflow.ts";
const PAY = `import { Step } from "@repo/workflow";
import type { z } from "zod";

import { orderPaidEvent } from "#src/orders/events/order-paid.event";

type Input = z.output<typeof orderPaidEvent.schema>;

@Workflow({
  slug: "pay-order",
  name: "Payer une commande",
  version: 1,
  trigger: { type: "event", event: orderPaidEvent.name },
  input: orderPaidEvent.schema,
})
export class PayOrderWorkflow {
  async run(input: Input) {
    await this.charge();
  }

  @Step()
  async charge() {}
}
`;

/** A workflow a route calls. */
const CHARGE_ORDER = "apps/api/src/orders/workflows/charge-order.workflow.ts";
const CHARGE = `import { Step } from "@repo/workflow";

@Workflow({
  slug: "charge-order",
  name: "Débiter une commande",
  version: 1,
  trigger: { type: "http" },
  route: { method: "POST", path: "/charge" },
})
export class ChargeOrderWorkflow {
  async run(input: { order_id: string }) {
    await this.charge();
  }

  @Step()
  async charge() {}
}
`;

/** A workflow written with `defineWorkflow`, whose type takes no description. */
const LEGACY_SYNC = "apps/api/src/ops/workflows/legacy-sync.workflow.ts";
const LEGACY = `import { defineWorkflow, step } from "@repo/workflow";
import { z } from "zod";

export const legacySync = defineWorkflow({
  slug: "legacy-sync",
  name: "Synchroniser l'ancien système",
  version: 1,
  trigger: { type: "event", event: "legacy.sync_requested" },
  input: z.object({ since: z.iso.datetime() }),
  async run(_ctx, input) {
    await step("export", async () => input.since);
  },
});
`;

/** A workflow an event of a package of the project starts, not one of its application. */
const BILL_ORDER = "apps/api/src/orders/workflows/bill-order.workflow.ts";
const BILL = PAY.replace(
  'import { orderPaidEvent } from "#src/orders/events/order-paid.event";',
  'import { invoiceSentEvent } from "@repo/billing/events/invoice-sent.event";',
)
  .replaceAll("orderPaidEvent", "invoiceSentEvent")
  .replace('slug: "pay-order"', 'slug: "bill-order"');

/** The text of WATCH_ORDER the API serves. */
let watchOrder = WATCH;
/** The texts of PAY_ORDER and CHARGE_ORDER the API serves. */
let payOrder = PAY;
let chargeOrder = CHARGE;

const AT = { from: 0, to: 10, line: 1, endLine: 1 };

/** What the index of the branch has: events of the application and of a package, a workflow. */
const INDEXED = [
  {
    kind: "event",
    path: "apps/api/src/orders/events/order-shipped.event.ts",
    at: AT,
    declaredAs: "orderShippedEvent",
    name: "order.shipped",
    fields: ["order_id"],
  },
  {
    kind: "event",
    path: "packages/billing/src/events/invoice-sent.event.ts",
    at: AT,
    declaredAs: "invoiceSentEvent",
    name: "invoice.sent",
    fields: [],
  },
  {
    kind: "event",
    path: "packages/billing/src/events/invoice-reminded.event.ts",
    at: AT,
    declaredAs: "invoiceRemindedEvent",
    name: "invoice.reminded_after_the_second_unpaid_period_of_a_yearly_subscription",
    fields: [],
  },
  {
    kind: "event",
    path: "apps/api/src/orders/events/order-paid.event.ts",
    at: AT,
    declaredAs: "orderPaidEvent",
    name: "order.paid",
    fields: ["order_id", "amount"],
  },
  {
    kind: "workflow",
    path: CHARGE_ORDER,
    at: AT,
    slug: "charge-order",
    name: "Débiter une commande",
    version: 1,
    trigger: { type: "http", method: "POST", path: "/charge" },
    emits: [],
    waits: [],
  },
];

/** The index of the branch, as the API answers it. */
const indexOf = (elements: readonly object[]) =>
  HttpResponse.json({ branch: "main", head: HEAD, truncated: false, problems: [], elements });

/** Holds every format request until the function it gives is called. */
const holdFormat = () => {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  gate = { promise, release };
  return () => {
    gate = undefined;
    release();
  };
};

beforeEach(() => {
  formats.length = 0;
  saves.length = 0;
  formatter = "up";
  formatRequests = 0;
  shipOrder = TEXT;
  watchOrder = WATCH;
  payOrder = PAY;
  chargeOrder = CHARGE;
});

afterEach(() => {
  gate?.release();
  gate = undefined;
  vi.restoreAllMocks();
});

const worker = mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  http.get("*/projects/:projectId/repository", () => HttpResponse.json(repository)),
  http.get("*/projects/:projectId/repository/drafts", () =>
    HttpResponse.json({ branch: "main", head: HEAD, drafts: [] }),
  ),
  http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
    const body = (await request.json()) as { path: string; content: string };
    saves.push(body.content);
    return HttpResponse.json({
      branch: "main",
      path: body.path,
      content: body.content,
      base: HEAD,
      baseSha: "a".repeat(40),
      updatedAt: "2026-11-25T10:00:00.000Z",
    });
  }),
  http.post("*/projects/:projectId/repository/format", async ({ request }) => {
    const body = (await request.json()) as { content: string };
    formatRequests += 1;
    if (gate) await gate.promise;
    if (formatter === "down") {
      return HttpResponse.json(
        { statusCode: 503, problem: "executor_unavailable", message: "Down" },
        { status: 503 },
      );
    }
    if (formatter === "invalid") {
      return HttpResponse.json(
        {
          statusCode: 400,
          problem: "unformatted",
          message: "The code cannot be formatted: Unexpected token.",
          said: "Unexpected token.",
        },
        { status: 400 },
      );
    }
    formats.push(body.content);
    // The formatter of the tests puts the spaces of an import right, and leaves a mark at the
    // end, once.
    const tidy = body.content.replace("import  {", "import {");
    return HttpResponse.json({
      content: tidy.endsWith(FORMATTED) ? tidy : `${tidy}${FORMATTED}`,
    });
  }),
  http.get("*/projects/:projectId/repository/index", () => indexOf(INDEXED)),
  http.get("*/projects/:projectId/repository/tree", ({ request }) =>
    HttpResponse.json({
      branch: "main",
      path: new URL(request.url).searchParams.get("path") ?? "",
      entries: [],
    }),
  ),
  http.get("*/projects/:projectId/repository/file", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    const content =
      {
        [REFUND_ORDER]: REFUND,
        [WATCH_ORDER]: watchOrder,
        [PAY_ORDER]: payOrder,
        [CHARGE_ORDER]: chargeOrder,
        [LEGACY_SYNC]: LEGACY,
        [BILL_ORDER]: BILL,
        [COUNT_ORDER]: COUNT,
      }[path] ?? shipOrder;
    return HttpResponse.json({
      branch: "main",
      path,
      sha: "a".repeat(40),
      commit: HEAD,
      size: content.length,
      encoding: "utf-8",
      content,
    });
  }),
);

/** An option of the menu that adds a part, by its label: the hint of the highlighted one aside. */
const label = (option: Element) => option.querySelector("span")?.textContent;

/**
 * A cell of a field table as it reads (G3): the name its field holds after its path, the type its
 * list has chosen, « oui » or « non » for a box, else its text.
 */
const cellText = (cell: Element) => {
  const name = cell.querySelector<HTMLInputElement>("input:not([type=checkbox])");
  if (name) return `${cell.textContent}${name.value}`;
  const type = cell.querySelector("select");
  if (type) return type.selectedOptions[0]?.textContent;
  const box = cell.querySelector<HTMLInputElement>("input[type=checkbox]");
  if (box) return box.checked ? "oui" : "non";
  return cell.textContent;
};

/** The code a preview of the menu that adds a part shows. */
const codeIn = (preview: { element: () => Element }) =>
  preview.element().querySelector("code")?.textContent;

/** The editor at a workflow, in the pile. */
const open = (path = SHIP_ORDER) => {
  setPreferences({ editorView: "pile" });
  return renderApp(`/projects/boutique/editor?path=${path}`, { keepPreferences: true });
};

/** As long as an edit may take under load: the writer, the formatter, the reading again. */
const SOON = { timeout: 5000 };

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Drafts the fake API keeps, by path: listed, read, saved and given up. */
const keepDrafts = () => {
  const drafts = new Map<string, string>();
  let discarding: Promise<void> | undefined;
  const meta = { base: HEAD, baseSha: "a".repeat(40), updatedAt: "2026-11-25T10:00:00.000Z" };
  worker.use(
    http.get("*/projects/:projectId/repository/drafts", () =>
      HttpResponse.json({
        branch: "main",
        head: HEAD,
        drafts: [...drafts.keys()].map((path) => ({
          path,
          kind: "modified",
          ...meta,
          stale: false,
          conflicted: false,
        })),
      }),
    ),
    http.get("*/projects/:projectId/repository/drafts/file", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      const content = drafts.get(path);
      return content === undefined
        ? HttpResponse.json(
            { statusCode: 404, problem: "not_found", message: "No draft" },
            { status: 404 },
          )
        : HttpResponse.json({ branch: "main", path, content, ...meta });
    }),
    http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
      const body = (await request.json()) as { path: string; content: string };
      saves.push(body.content);
      drafts.set(body.path, body.content);
      return HttpResponse.json({
        branch: "main",
        path: body.path,
        content: body.content,
        ...meta,
      });
    }),
    http.delete("*/projects/:projectId/repository/drafts", async ({ request }) => {
      await discarding;
      drafts.delete(new URL(request.url).searchParams.get("path")!);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  /** Holds each discard until the function it gives is called. */
  const holdDiscards = () => {
    let release = () => {};
    discarding = new Promise<void>((resolve) => {
      release = resolve;
    });
    return release;
  };
  return { drafts, holdDiscards };
};

/**
 * A draft of PAY_ORDER (or of `path`, holding `text`) the branch went past, as the fake API keeps
 * it: merged, it takes `version: 2` from the branch, more slowly than a write lands (`mergeMs`).
 * The base each save carried is kept.
 */
const staleDraft = (mergeMs = 200, { path = PAY_ORDER, text = PAY } = {}) => {
  const DRAFTED = { baseSha: "a".repeat(40), updatedAt: "2026-11-25T10:00:00.000Z" };
  const draft = { stored: text, stale: true, merged: [] as string[], bases: [] as string[] };
  worker.use(
    http.get("*/projects/:projectId/repository/drafts", () =>
      HttpResponse.json({
        branch: "main",
        head: HEAD,
        drafts: [
          {
            path,
            kind: "modified",
            base: HEAD,
            ...DRAFTED,
            stale: draft.stale,
            conflicted: false,
          },
        ],
      }),
    ),
    http.get("*/projects/:projectId/repository/drafts/file", () =>
      HttpResponse.json({
        branch: "main",
        path,
        content: draft.stored,
        base: HEAD,
        ...DRAFTED,
      }),
    ),
    http.put("*/projects/:projectId/repository/drafts", async ({ request }) => {
      const body = (await request.json()) as { path: string; content: string; base: string };
      saves.push(body.content);
      // The save of another file, which a pane of the test before sent as it went: not this draft.
      if (body.path === path) {
        draft.bases.push(body.base);
        draft.stored = body.content;
      }
      return HttpResponse.json({
        branch: "main",
        path: body.path,
        content: body.content,
        base: body.base,
        ...DRAFTED,
      });
    }),
    http.post("*/projects/:projectId/repository/drafts/merge", async () => {
      // Slower than the write a field sends: the draft is merged as the server holds it.
      await pause(mergeMs);
      draft.merged.push(draft.stored);
      draft.stored = draft.stored.replace("version: 1", "version: 2");
      draft.stale = false;
      return HttpResponse.json({
        conflicts: 0,
        deleted: false,
        draft: {
          branch: "main",
          path,
          content: draft.stored,
          base: "b".repeat(40),
          ...DRAFTED,
        },
      });
    }),
  );
  return draft;
};

/** The text of the editor of code, behind the views. */
const code = () =>
  [...document.querySelectorAll(".cm-content .cm-line")].map((line) => line.textContent).join("\n");

/** The live region above the tabs of a workflow, which says what the formatter said. */
const formatStatus = () => {
  const tabs = document.querySelector('[role="tablist"][aria-label="Parties du workflow"]');
  const found = [...document.querySelectorAll<HTMLElement>('[role="status"]')].find(
    (status) => tabs !== null && status.nextElementSibling === tabs.parentElement,
  );
  if (!found) throw new Error("No live region above the tabs");
  return found;
};

describe("the drawer writes the settings of a part in the code", () => {
  it("writes the attempts of a step in its decorator, reads it again, and saves the draft", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    const attempts = drawer.getByRole("textbox", { name: "Essais" });
    await expect.element(attempts).toHaveValue("3");

    await attempts.fill("5");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain("@Step({ attempts: 5 })");
    // The pile reads the code again, and the drawer stays on its part.
    await expect
      .element(screen.getByRole("button", { name: /^label Appel HTTP POST .* · 5 essais$/ }), SOON)
      .toBeVisible();
    await expect.element(drawer.getByRole("textbox", { name: "Essais" })).toHaveValue("5");
    // As the formatter left it, not as the writer wrote it.
    expect(code()).toContain("@Step({ attempts: 5 })");
    expect(code()).toContain("// formatted");
    // The field the edit was typed in keeps the focus.
    expect(document.activeElement).toBe(attempts.element());
    // As typing does: saved as a draft a moment later.
    await expect.poll(() => saves.at(-1), SOON).toContain("@Step({ attempts: 5 })");
  });

  it("says why an edit cannot be made, and leaves the code as it was", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });

    const attempts = drawer.getByRole("textbox", { name: "Essais" });
    await attempts.fill("0");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(drawer.getByRole("alert"), SOON)
      .toHaveTextContent("Le nombre d'essais est un entier, au moins 1.");
    // Said to whoever is in the field.
    await expect.element(attempts).toHaveAttribute("aria-invalid", "true");
    expect(attempts.element().getAttribute("aria-describedby")).toContain(
      drawer.getByRole("alert").element().id,
    );
    expect(formats).toEqual([]);
    expect(code()).toContain("@Step({ attempts: 3 })");
  });

  it("goes on with a value when the step fails, which a field then sets", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });

    await drawer.getByRole("button", { name: "Continuer avec une valeur" }).click();
    await expect
      .poll(code, SOON)
      .toContain('@Step({ attempts: 3, onFailure: { action: "skip", value: null } })');
    const value = drawer.getByRole("textbox", { name: "Valeur avec laquelle le run continue" });
    await expect.element(value).toHaveValue("null");
    await value.fill("[]");
    await userEvent.keyboard("{Enter}");
    await expect.poll(code, SOON).toContain('onFailure: { action: "skip", value: [] }');
    await expect
      .element(
        screen.getByRole("button", { name: /si l'étape échoue, continuer avec \[\]$/ }),
        SOON,
      )
      .toBeVisible();
  });

  it("changes a sleep, a failure and a rollback, the drawer kept on a part with no key", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^cool_down Dormir/ }).click();
    await screen.getByRole("textbox", { name: "Durée" }).fill("2h");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("button", { name: /^cool_down Dormir 2h$/ }), SOON)
      .toBeVisible();

    await screen.getByRole("button", { name: /^Alors Échouer 400/ }).click();
    const failure = screen.getByRole("complementary", { name: "400 · Échouer" });
    await failure.getByRole("textbox", { name: "Message" }).fill("Gone");
    await userEvent.keyboard("{Enter}");
    await expect.poll(code, SOON).toContain('throw new WorkflowError(400, "Gone");');
    await expect.element(failure.getByRole("textbox", { name: "Message" })).toHaveValue("Gone");

    await screen.getByRole("button", { name: /^Défaire ce bloc/ }).click();
    await screen.getByRole("button", { name: "Tout le run" }).click();
    await expect.poll(code, SOON).toContain('await rollback({ scope: "run" });');
    await expect
      .element(screen.getByRole("complementary", { name: "Défaire tout le run · Défaire" }), SOON)
      .toBeVisible();
  });

  it("writes the change as written when the formatter cannot be had", async () => {
    formatter = "down";
    const screen = await open();
    await screen.getByRole("button", { name: /^cool_down Dormir/ }).click();
    await screen.getByRole("textbox", { name: "Durée" }).fill("30m");
    await userEvent.keyboard("{Enter}");
    await expect.poll(code, SOON).toContain('await sleep("30m", { key: "cool_down" });');
    expect(code()).not.toContain("// formatted");
    // A formatter that cannot be had says nothing.
    expect(formatStatus().textContent).toBe("");
    expect(screen.getByRole("complementary").element().textContent).not.toContain(
      "Écrit sans mise en forme",
    );
    // Its save landed: left waiting, the pane gone would send it in the test after.
    await expect.poll(() => saves.at(-1), SOON).toContain('sleep("30m"');
  });

  it("writes the change as written when the file does not format, and says why", async () => {
    formatter = "invalid";
    const screen = await open();
    await screen.getByRole("button", { name: /^cool_down Dormir/ }).click();
    const drawer = screen.getByRole("complementary", { name: "cool_down · Dormir" });
    // Where it is said is in the page before it, above the tabs, empty and drawn: a screen reader
    // reads it as it comes. The drawer has no region of its own.
    const region = formatStatus();
    expect(region.textContent).toBe("");
    expect(getComputedStyle(region).display).not.toBe("none");
    expect(drawer.getByRole("status").query()).toBeNull();
    await drawer.getByRole("textbox", { name: "Durée" }).fill("30m");
    await userEvent.keyboard("{Enter}");

    await expect.poll(code, SOON).toContain('await sleep("30m", { key: "cool_down" });');
    expect(code()).not.toContain("// formatted");
    const said = "Écrit sans mise en forme. Ce code ne se formate pas : Unexpected token.";
    await expect.poll(() => region.textContent, SOON).toBe(said);
    // Said and shown by the region above the tabs, the drawer open under it; not twice.
    const shownAbove = () => region.firstElementChild!.getBoundingClientRect().width > 1;
    expect(shownAbove()).toBe(true);
    expect(drawer.element().textContent).not.toContain("Écrit sans mise en forme");
    expect(drawer.getByRole("alert").query()).toBeNull();
    // From one tab or view to another, the region keeps its text and its place: nothing is said
    // again, and the tabs do not move.
    const tabs = screen.getByRole("tablist", { name: "Parties du workflow" }).element();
    const top = tabs.getBoundingClientRect().top;
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => changes.push(...records));
    observer.observe(region, { childList: true, characterData: true, subtree: true });
    for (const name of ["Réglages", "Étapes", "Documentation", "Étapes"]) {
      const tab = screen.getByRole("tab", { name });
      await tab.click();
      await expect.element(tab).toHaveAttribute("aria-selected", "true");
      expect(shownAbove(), name).toBe(true);
      expect(tabs.getBoundingClientRect().top, name).toBe(top);
    }
    await screen.getByRole("button", { name: "Code", exact: true }).click();
    await expect.poll(() => document.querySelector(".cm-content")?.checkVisibility()).toBe(true);
    expect(shownAbove()).toBe(true);
    expect(tabs.getBoundingClientRect().top).toBe(top);
    observer.disconnect();
    expect(changes.map((change) => change.type)).toEqual([]);
    expect(region.textContent).toBe(said);
    await expect.poll(() => saves.at(-1), SOON).toContain('sleep("30m"');
  });

  it("says why when the writer fails, and lets the field be used again", async () => {
    const failed = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(elementIndex.editWorkflow).mockImplementationOnce(() => {
      throw new Error("A bug of the writer");
    });
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    const attempts = drawer.getByRole("textbox", { name: "Essais" });
    await attempts.fill("5");
    await userEvent.keyboard("{Enter}");

    await expect
      .element(drawer.getByRole("alert"), SOON)
      .toHaveTextContent("Cette modification n'a pas pu s'écrire : faites-la dans la vue Code.");
    expect(failed).toHaveBeenCalled();
    expect(code()).toContain("@Step({ attempts: 3 })");
    await expect.element(attempts).not.toHaveAttribute("readonly");
    // Written once the writer works again.
    await attempts.fill("6");
    await userEvent.keyboard("{Enter}");
    await expect.poll(code, SOON).toContain("@Step({ attempts: 6 })");
  });

  it("is taken back by Ctrl Z in the code, as one step", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^cool_down Dormir/ }).click();
    await screen.getByRole("textbox", { name: "Durée" }).fill("2h");
    await userEvent.keyboard("{Enter}");
    await expect.poll(code, SOON).toContain('sleep("2h"');

    await screen.getByRole("button", { name: "Code", exact: true }).click();
    await userEvent.click(document.querySelector(".cm-content")!);
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.poll(code, SOON).toContain('sleep("1h"');
  });
});

describe("an event the decorator of a workflow does not declare", () => {
  // The page of the events and the flow drew it as nobody's, and only the home of the editor said
  // why (test of 2026-12-15, K21).
  it("is said above the file, and added to the list from there (K21)", async () => {
    const screen = await renderApp(`/projects/boutique/editor?path=${SHIP_ORDER}`);
    const said = screen.getByText(
      "Le code de ship-order émet shipping.failed, que son décorateur ne déclare pas dans emits.",
    );
    await expect.element(said).toBeVisible();
    await screen.getByRole("button", { name: "Ajouter à emits" }).click();
    await expect.element(said).not.toBeInTheDocument();
    await expect
      .poll(() => saves.at(-1))
      .toContain(
        '@Workflow({ slug: "ship-order", trigger: { type: "manual" }, emits: ["shipping.failed"] })',
      );
  });
});

describe("the fields of the drawer", () => {
  it("writes a field when it is left, and a choice clicked meanwhile after it", async () => {
    const release = holdFormat();
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    await drawer.getByRole("textbox", { name: "Essais" }).fill("5");
    // The click leaves the field, which writes it, then asks for the choice.
    await drawer.getByRole("button", { name: "Continuer avec une valeur" }).click();
    await expect.poll(() => formatRequests, SOON).toBe(1);
    // A removal waits for it.
    await drawer.getByRole("button", { name: "Supprimer" }).click();
    const remove = drawer.getByRole("button", { name: "Oui, supprimer" });
    await expect.element(remove).toBeDisabled();
    release();

    await expect
      .poll(code, SOON)
      .toContain('@Step({ attempts: 5, onFailure: { action: "skip", value: null } })');
    expect(drawer.getByRole("alert").query()).toBeNull();
    await expect.element(remove).not.toBeDisabled();
  });

  it("writes a choice clicked meanwhile in a file the formatter changes above and below it", async () => {
    shipOrder = UNTIDY;
    const release = holdFormat();
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    await drawer.getByRole("textbox", { name: "Essais" }).fill("5");
    await drawer.getByRole("button", { name: "Continuer avec une valeur" }).click();
    await expect.poll(() => formatRequests, SOON).toBe(1);
    release();

    // The step is found again in the formatted text, its offset gone with what changed around it.
    await expect
      .poll(code, SOON)
      .toContain('@Step({ attempts: 5, onFailure: { action: "skip", value: null } })');
    expect(code()).toContain(
      'import { emit, group, rollback, sleep, Step } from "@repo/workflow";',
    );
    expect(drawer.getByRole("alert").query()).toBeNull();
  });

  it("keeps a choice shown until the code reads it: it never flips back", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^Défaire ce bloc/ }).click();
    const drawer = screen.getByRole("complementary", { name: "Défaire ce bloc · Défaire" });
    const block = drawer.getByRole("button", { name: "Ce bloc" }).element();
    const pressed: (string | null)[] = [];
    const observer = new MutationObserver(() => pressed.push(block.getAttribute("aria-pressed")));
    observer.observe(block, { attributes: true, attributeFilter: ["aria-pressed"] });
    await drawer.getByRole("button", { name: "Tout le run" }).click();

    await expect.poll(code, SOON).toContain('await rollback({ scope: "run" });');
    await expect
      .element(screen.getByRole("complementary", { name: "Défaire tout le run · Défaire" }), SOON)
      .toBeVisible();
    observer.disconnect();
    expect(pressed).toEqual(["false"]);
  });

  it("draws a choice as wide as its options, not as the drawer", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^Défaire ce bloc/ }).click();
    const drawer = screen.getByRole("complementary", { name: "Défaire ce bloc · Défaire" });
    const choice = drawer.getByRole("group", { name: "Portée" }).element();
    const options = [...choice.querySelectorAll("button")].reduce(
      (width, option) => width + option.getBoundingClientRect().width,
      0,
    );
    expect(choice.getBoundingClientRect().width).toBeLessThan(options + 8);
  });

  it("takes a choice once while it is written: a second click asks for nothing", async () => {
    const release = holdFormat();
    const screen = await open();
    await screen.getByRole("button", { name: /^Défaire ce bloc/ }).click();
    const drawer = screen.getByRole("complementary", { name: "Défaire ce bloc · Défaire" });
    const run = drawer.getByRole("button", { name: "Tout le run" });
    await run.click();
    // Shown at once.
    await expect.element(run).toHaveAttribute("aria-pressed", "true");
    await drawer.getByRole("button", { name: "Ce bloc" }).click();
    await run.click();
    release();

    await expect.poll(code, SOON).toContain('await rollback({ scope: "run" });');
    expect(formatRequests).toBe(1);
    await expect
      .element(screen.getByRole("complementary", { name: "Défaire tout le run · Défaire" }), SOON)
      .toBeVisible();
    expect(screen.getByRole("alert").query()).toBeNull();
  });

  it("starts afresh on another part: what was typed for one never shows for the other", async () => {
    const screen = await open(REFUND_ORDER);
    await screen.getByRole("button", { name: /^check Étape de code/ }).click();
    const check = screen.getByRole("complementary", { name: "check · Étape de code" });
    await check.getByRole("textbox", { name: "Essais" }).fill("5");
    // Leaving the field for the other part writes the first one.
    await screen.getByRole("button", { name: /^notify Étape de code/ }).click();

    const notify = screen.getByRole("complementary", { name: "notify · Étape de code" });
    await expect.element(notify.getByRole("textbox", { name: "Essais" })).toHaveValue("");
    await expect.poll(code, SOON).toContain("@Step({ attempts: 5 })\n  async check() {}");
    // Its field, left, writes nothing.
    await notify.getByRole("textbox", { name: "Essais" }).click();
    await notify.getByRole("textbox", { name: "Identifiant" }).click();
    expect(code()).toContain("@Step()\n  async notify() {}");
    expect(notify.getByRole("alert").query()).toBeNull();
  });

  it("puts a field back on Échap, and closes the drawer on the next", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    const attempts = drawer.getByRole("textbox", { name: "Essais" });
    await attempts.fill("9");
    await userEvent.keyboard("{Escape}");
    await expect.element(attempts).toHaveValue("3");
    await expect.element(drawer).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(drawer).not.toBeInTheDocument();
    expect(formatRequests).toBe(0);
    expect(code()).toContain("@Step({ attempts: 3 })");
  });

  it("shows a setting written as code, which a value then replaces", async () => {
    const screen = await open(REFUND_ORDER);
    await screen.getByRole("button", { name: /^refund Étape de code/ }).click();
    const refund = screen.getByRole("complementary", { name: "refund · Étape de code" });
    const attempts = refund.getByRole("textbox", { name: "Essais" });
    // The code is said, not offered to edit: what is typed is a value of its own.
    await expect.element(attempts).toHaveValue("");
    await expect
      .element(attempts)
      .toHaveAccessibleDescription(/^Écrit en code : MAX\. Une valeur ici le remplace\./);
    // Left empty, it writes nothing.
    await attempts.click();
    await refund.getByRole("textbox", { name: "Identifiant" }).click();
    expect(formatRequests).toBe(0);

    await screen.getByRole("button", { name: /^shipped Attendre/ }).click();
    const wait = screen.getByRole("complementary", { name: "shipped · Attendre" });
    const timeout = wait.getByRole("textbox", { name: "Délai" });
    await expect.element(timeout).toHaveValue("");
    await expect.element(timeout).toHaveAccessibleDescription(/^Écrit en code : 60000\./);
    await expect.element(timeout).not.toHaveAttribute("placeholder");
    // It does not wait without end: no « Vide : … » for a setting the code gives.
    await expect.element(timeout).not.toHaveAccessibleDescription(/Vide/);
    await timeout.fill("2m");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(code, SOON)
      .toContain('await waitFor(orderShippedEvent, { key: "shipped", timeout: "2m" });');
  });

  it("changes the code of a failure and keeps its message written as a template", async () => {
    const screen = await open(REFUND_ORDER);
    await screen.getByRole("button", { name: /^Alors Échouer 404/ }).click();
    const failure = screen.getByRole("complementary", { name: "404 · Échouer" });
    const message = failure.getByRole("textbox", { name: "Message" });
    // The template is said, not put in the field: an edit of it would write it as a text.
    await expect.element(message).toHaveValue("");
    await expect
      .element(message)
      .toHaveAccessibleDescription(
        "Écrit en code : `Order ${input.order_id} not found`. Une valeur ici le remplace.",
      );
    await failure.getByRole("textbox", { name: "Code" }).fill("410");
    await userEvent.keyboard("{Enter}");

    await expect
      .poll(code, SOON)
      .toContain("throw new WorkflowError(410, `Order ${input.order_id} not found`);");
    // A message typed replaces it with a text of its own.
    await screen
      .getByRole("complementary", { name: "410 · Échouer" })
      .getByRole("textbox", { name: "Message" })
      .fill("Unknown order");
    await userEvent.keyboard("{Enter}");
    await expect.poll(code, SOON).toContain('throw new WorkflowError(410, "Unknown order");');
  });

  it("sets what undoes a step in its own decorator, with neither adding nor removing", async () => {
    const screen = await open(REFUND_ORDER);
    await screen.getByRole("button", { name: "Déplier Pour défaire : cancelRefund" }).click();
    await screen.getByRole("button", { name: /^cancelRefund Étape de code/ }).click();
    const drawer = screen.getByRole("complementary", { name: "cancelRefund · Étape de code" });
    await expect.element(drawer.getByRole("textbox", { name: "Essais" })).toHaveValue("5");
    expect(drawer.getByRole("button", { name: "Ajouter après" }).query()).toBeNull();
    expect(drawer.getByRole("button", { name: "Supprimer" }).query()).toBeNull();

    await drawer.getByRole("textbox", { name: "Essais" }).fill("9");
    await userEvent.keyboard("{Enter}");
    await expect.poll(code, SOON).toContain("@Step({ attempts: 9 })\n  async cancelRefund()");
    // The step it undoes is as it was.
    expect(code()).toContain('@Step({ attempts: MAX, undo: "cancelRefund" })');
  });
});

describe("the specialised fields of the drawer (P15)", () => {
  it("shows a duration as a number and its unit, and writes the unit picked at once", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^cool_down Dormir/ }).click();
    const drawer = screen.getByRole("complementary", { name: "cool_down · Dormir" });
    const number = drawer.getByRole("textbox", { name: "Durée" });
    const unit = drawer.getByRole("combobox", { name: "Durée : unité" });
    await expect.element(number).toHaveValue("1");
    await expect.element(unit).toHaveValue("h");
    // The units as French names them.
    const units = [...(unit.element() as HTMLSelectElement).options].map((option) => option.text);
    expect(units).toEqual(["ms", "s", "min", "h", "j"]);

    await unit.selectOptions("min");
    await expect.poll(code, SOON).toContain('await sleep("1m", { key: "cool_down" });');
    expect(formats).toHaveLength(1);

    // A decimal written as French writes it, in the unit shown.
    await number.fill("1,5");
    await userEvent.keyboard("{Enter}");
    await expect.poll(code, SOON).toContain('await sleep("1.5m", { key: "cool_down" });');
    await expect.element(number).toHaveValue("1.5");
    await expect.element(unit).toHaveValue("m");
  });

  it("offers the unit of what applies when the code says nothing, and writes a delay in it", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    const backoff = drawer.getByRole("textbox", { name: "Délai entre les essais" });
    await expect.element(backoff).toHaveValue("");
    await expect.element(backoff).toHaveAttribute("placeholder", "1");
    await expect
      .element(drawer.getByRole("combobox", { name: "Délai entre les essais : unité" }))
      .toHaveValue("s");
    await backoff.fill("3");
    await userEvent.keyboard("{Enter}");
    await expect.poll(code, SOON).toContain('@Step({ attempts: 3, backoff: "3s" })');
  });

  it("says why a duration is refused, and puts its number and its unit back on Échap", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^cool_down Dormir/ }).click();
    const drawer = screen.getByRole("complementary", { name: "cool_down · Dormir" });
    const number = drawer.getByRole("textbox", { name: "Durée" });
    const unit = drawer.getByRole("combobox", { name: "Durée : unité" });
    await number.fill("bientôt");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(drawer.getByRole("alert"), SOON)
      .toHaveTextContent("Une durée s'écrit 500ms, 5s, 10m, 2h ou 7d.");
    await expect.element(number).toHaveAttribute("aria-invalid", "true");
    expect(number.element().getAttribute("aria-describedby")).toContain(
      drawer.getByRole("alert").element().id,
    );
    expect(formats).toEqual([]);

    await userEvent.keyboard("{Escape}");
    await expect.element(number).toHaveValue("1");
    expect(drawer.getByRole("alert").query()).toBeNull();
    // A unit moved to with the keys, not written yet.
    (unit.element() as HTMLSelectElement).focus();
    await userEvent.keyboard("{ArrowUp}");
    await expect.element(unit).toHaveValue("m");
    await userEvent.keyboard("{Escape}");
    await expect.element(unit).toHaveValue("h");
    await expect.element(drawer).toBeVisible();
    // The next Échap closes the drawer.
    await userEvent.keyboard("{Escape}");
    await expect.element(drawer).not.toBeInTheDocument();
    expect(formatRequests).toBe(0);
  });

  it("shows a duration the engine would not read as it is, in a field of text", async () => {
    shipOrder = TEXT.replace('sleep("1h"', 'sleep("1 hour"');
    const screen = await open();
    await screen.getByRole("button", { name: /^cool_down Dormir/ }).click();
    const drawer = screen.getByRole("complementary", { name: "cool_down · Dormir" });
    await expect.element(drawer.getByRole("textbox", { name: "Durée" })).toHaveValue("1 hour");
    expect(drawer.getByRole("combobox", { name: "Durée : unité" }).query()).toBeNull();
  });

  it("adds and takes off an attempt with + and −, written at once", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    const attempts = drawer.getByRole("textbox", { name: "Essais" });
    await drawer.getByRole("button", { name: "Un essai de plus" }).click();
    await expect.poll(code, SOON).toContain("@Step({ attempts: 4 })");
    await expect.element(attempts).toHaveValue("4");
    await drawer.getByRole("button", { name: "Un essai de moins" }).click();
    await expect.poll(code, SOON).toContain("@Step({ attempts: 3 })");
    await expect.element(attempts).toHaveValue("3");
    expect(formats).toHaveLength(2);
  });

  it("takes no attempt below one, and moves no attempts written as code", async () => {
    const screen = await open(REFUND_ORDER);
    await screen.getByRole("button", { name: /^check Étape de code/ }).click();
    const check = screen.getByRole("complementary", { name: "check · Étape de code" });
    // None written: one applies, the least there is.
    await expect.element(check.getByRole("button", { name: "Un essai de moins" })).toBeDisabled();
    await check.getByRole("button", { name: "Un essai de plus" }).click();
    await expect.poll(code, SOON).toContain("@Step({ attempts: 2 })\n  async check()");

    await screen.getByRole("button", { name: /^refund Étape de code/ }).click();
    const refund = screen.getByRole("complementary", { name: "refund · Étape de code" });
    await expect.element(refund.getByRole("button", { name: "Un essai de plus" })).toBeDisabled();
    await expect.element(refund.getByRole("button", { name: "Un essai de moins" })).toBeDisabled();
    expect(code()).toContain('@Step({ attempts: MAX, undo: "cancelRefund" })');
  });

  it("shows the method of a call in its colour, as it is picked", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    const method = drawer.getByRole("combobox", { name: "Méthode" });
    const text = getComputedStyle(drawer.element()).color;
    const colour = () => getComputedStyle(method.element()).color;
    const post = colour();
    expect(post).not.toBe(text);
    await method.selectOptions("GET");
    await expect.poll(colour, SOON).not.toBe(post);
    expect(colour()).not.toBe(text);
    // Its write landed: left waiting, it would land in the test after.
    await expect.poll(() => formats.at(-1), SOON).toContain('method: "GET"');
  });
});

describe("the code of a block of code in its drawer", () => {
  it("shows its code in colour, and writes it in its place at the indentation of its block", async () => {
    const screen = await open(COUNT_ORDER);
    await screen.getByRole("button", { name: /^Code let total = 0;/ }).click();
    const drawer = screen.getByRole("complementary", { name: "Code · Code" });
    const field = drawer.getByRole("textbox", { name: "Code" });
    await expect.element(field).toHaveValue(COUNT_CODE);
    // In the colours of the editor, behind the field.
    await expect
      .poll(() => field.element().previousElementSibling?.querySelectorAll("span[style]").length)
      .toBeGreaterThan(3);

    // Entrée starts a line: nothing is written.
    await field.click();
    await userEvent.keyboard("{Control>}{End}{/Control}{Enter}total *= 2;");
    expect(formats).toEqual([]);
    await expect.element(field).toHaveValue(`${COUNT_CODE}\ntotal *= 2;`);
    // Ctrl Entrée writes it, its lines at the indentation of the block.
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("      total += item.quantity;\n    }\n    total *= 2;\n    await this.report();");
    // Read again, the drawer stays on it, and the field keeps the focus.
    await expect.poll(code, SOON).toContain("    total *= 2;\n    await this.report();");
    await expect.element(field).toHaveValue(`${COUNT_CODE}\ntotal *= 2;`);
    expect(document.activeElement).toBe(field.element());
  });

  it("refuses code that would leave its block, says why, and puts the code back on Échap", async () => {
    const screen = await open(COUNT_ORDER);
    await screen.getByRole("button", { name: /^Code let total = 0;/ }).click();
    const drawer = screen.getByRole("complementary", { name: "Code · Code" });
    const field = drawer.getByRole("textbox", { name: "Code" });
    await expect.element(field).toHaveValue(COUNT_CODE);

    await field.fill("let total = 0;\n}\nfunction more() {");
    // Leaving the field writes it, as Ctrl Entrée does.
    (field.element() as HTMLElement).blur();
    await expect
      .element(drawer.getByRole("alert"), SOON)
      .toHaveTextContent(
        "Ce code sort de son bloc (une accolade le ferme) : écrivez-le dans la vue Code.",
      );
    await expect.element(field).toHaveAttribute("aria-invalid", "true");
    expect(formats).toEqual([]);
    // The first Échap puts the code back, the next closes the drawer.
    await field.click();
    await userEvent.keyboard("{Escape}");
    await expect.element(field).toHaveValue(COUNT_CODE);
    await expect.element(drawer.getByRole("alert")).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await expect.element(drawer).not.toBeInTheDocument();
  });
});

describe("adding, removing and renaming parts", () => {
  it("removes a part from its drawer once asked, with what nothing reads any more", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    await drawer.getByRole("button", { name: "Supprimer" }).click();
    const asked = drawer.getByRole("group", { name: "Supprimer cette partie" });
    await expect.element(asked).toBeVisible();
    expect(asked.element().textContent).toContain(
      "Les méthodes et les imports que plus rien n'utilise partent avec.",
    );
    // Annuler keeps it.
    await asked.getByRole("button", { name: "Annuler" }).click();
    expect(formatRequests).toBe(0);
    await drawer.getByRole("button", { name: "Supprimer" }).click();
    await drawer.getByRole("button", { name: "Oui, supprimer" }).click();

    await expect.poll(code, SOON).not.toContain("this.label()");
    expect(code()).not.toContain("async label()");
    expect(code()).not.toContain("@repo/workflow/runtime");
    await expect.element(drawer).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: /^label Appel HTTP/ }))
      .not.toBeInTheDocument();
  });

  it("puts adding and removing side by side, Supprimer last", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    const add = drawer.getByRole("button", { name: "Ajouter après" });
    await expect.element(add).toBeVisible();
    const after = add.element().getBoundingClientRect();
    const remove = drawer
      .getByRole("button", { name: "Supprimer" })
      .element()
      .getBoundingClientRect();
    expect(remove.top).toBe(after.top);
    expect(remove.left).toBeGreaterThan(after.right);
  });

  it("adds a part after another, and first in a part of a block, its drawer open on it", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après label" });
    await menu.getByRole("option", { name: "Dormir", exact: true }).click();

    await expect.element(menu, SOON).not.toBeInTheDocument();
    await expect
      .poll(code, SOON)
      .toContain('await this.label();\n        await sleep("1h", { key: "pause" });');
    await expect
      .element(screen.getByRole("button", { name: /^pause Dormir 1h$/ }), SOON)
      .toBeVisible();
    // The part added is chosen: its drawer is open on what is left to set.
    await expect
      .element(screen.getByRole("complementary", { name: "pause · Dormir" }), SOON)
      .toBeVisible();

    await screen.getByRole("button", { name: /^Essayer/ }).click();
    await screen.getByRole("button", { name: "Dans Toujours" }).click();
    await screen
      .getByRole("dialog", { name: "Ajouter dans Toujours d'Essayer" })
      .getByRole("option", { name: "Étape de code", exact: true })
      .click();
    await expect.poll(code, SOON).toContain("} finally {\n        await this.runCode();\n      }");
    expect(code()).toContain("@Step()\n  async runCode() {}");
    await expect
      .element(screen.getByRole("complementary", { name: "runCode · Étape de code" }), SOON)
      .toBeVisible();
  });

  it("offers the kinds in groups under its button, and previews the one highlighted", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const opener = screen.getByRole("button", { name: "Ajouter après" });
    await opener.click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après label" });
    const field = menu.getByRole("combobox", { name: "Filtrer les éléments" });
    await expect.element(field).toHaveFocus();
    const offered = (group: string) =>
      menu.getByRole("group", { name: group }).getByRole("option").elements().map(label);
    // No table in the project, no function in its modules: the kinds that need one stay, to
    // create it (owner's ask, 2026-12-09).
    expect(offered("Données")).toEqual([
      "Lire une ligne",
      "Lire des lignes",
      "Compter des lignes",
      "Additionner une colonne",
      "Insérer une ligne",
      "Mettre à jour",
      "Supprimer des lignes",
    ]);
    expect(offered("Contrôle")).toEqual(["Si", "Pour chaque", "Essayer", "Groupe", "Dormir"]);
    expect(offered("Appels")).toEqual(["Appel HTTP", "Étape de code", "Appeler une fonction"]);
    expect(offered("Événements")).toEqual(["Émettre", "Attendre un événement"]);
    expect(offered("Fin")).toEqual(["Échouer"]);
    // At its button: under it, or over it when the page has no room below.
    const button = opener.element().getBoundingClientRect();
    const box = menu.element().getBoundingClientRect();
    expect(box.top >= button.bottom - 1 || box.bottom <= button.top + 1).toBe(true);
    expect(box.left < button.right && box.right > button.left).toBe(true);

    // The first is highlighted, and previewed: what it does, and here the table it lacks.
    const first = menu.getByRole("option", { name: "Lire une ligne", exact: true });
    await expect.element(first).toHaveAttribute("aria-selected", "true");
    expect(field.element().getAttribute("aria-activedescendant")).toBe(first.element().id);
    await expect
      .element(
        menu
          .getByRole("region", { name: "Aperçu : Lire une ligne" })
          .getByRole("button", { name: "Nouvelle table…" }),
      )
      .toBeVisible();

    // One that writes at once: what it does, the code it writes.
    await menu.getByRole("option", { name: "Si", exact: true }).hover();
    const preview = menu.getByRole("region", { name: "Aperçu : Si" });
    await expect.element(preview).toBeVisible();
    expect(preview.element().textContent).toContain(
      "Fait une chose ou une autre selon une condition",
    );
    expect(codeIn(preview)).toBe("if (true) {\n}");

    // Another, under the pointer: its row among those around it, its code, its name.
    await menu.getByRole("option", { name: "Appel HTTP", exact: true }).hover();
    const http = menu.getByRole("region", { name: "Aperçu : Appel HTTP" });
    await expect.element(http).toBeVisible();
    expect(codeIn(http)).toBe(
      'await this.callHttp();\n\n@Step()\nasync callHttp() {\n  return httpRequest({ method: "GET", url: "https://" });\n}',
    );
    expect(http.element().textContent).toContain("labelAppel HTTP");
    expect(http.element().textContent).toContain("callHttpAppel HTTP");
    expect(http.element().textContent).toContain("Nom donné callHttp");
  });

  it("filters the kinds by name or by what they do, accents aside", async () => {
    const screen = await open();
    await screen
      .getByRole("button", { name: "Ajouter une partie à la fin du workflow", includeHidden: true })
      .click();
    const menu = screen.getByRole("dialog", { name: "Ajouter à la fin du workflow" });
    const field = menu.getByRole("combobox", { name: "Filtrer les éléments" });
    const offered = () => menu.getByRole("option").elements().map(label);
    await field.fill("etape de");
    // « une étape de celui-ci » is in what Appeler une fonction does.
    expect(offered()).toEqual(["Étape de code", "Appeler une fonction"]);
    // What they do: « pause » is in what Dormir and Attendre do.
    await field.fill("pause");
    expect(offered()).toEqual(["Dormir", "Attendre un événement"]);
    await expect
      .element(menu.getByRole("option", { name: "Dormir", exact: true }))
      .toHaveAttribute("aria-selected", "true");
    await field.fill("zzz");
    expect(offered()).toEqual([]);
    await expect.element(menu.getByText("Aucun élément ne répond à « zzz ».")).toBeVisible();
  });

  it("moves with the arrows, adds with Entrée, and gives the focus back on Échap", async () => {
    const screen = await open();
    const end = screen.getByRole("button", {
      name: "Ajouter une partie à la fin du workflow",
      includeHidden: true,
    });
    await end.click();
    const menu = screen.getByRole("dialog", { name: "Ajouter à la fin du workflow" });
    await userEvent.keyboard("{ArrowUp}");
    await expect
      .element(menu.getByRole("option", { name: "Échouer", exact: true }))
      .toHaveAttribute("aria-selected", "true");
    // Round to the first, then down the seven rows of Données to Si and Pour chaque.
    await userEvent.keyboard(
      "{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}",
    );
    await expect.element(menu.getByRole("region", { name: "Aperçu : Pour chaque" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(menu).not.toBeInTheDocument();
    await expect.element(end).toHaveFocus();
    expect(formatRequests).toBe(0);

    await end.click();
    await userEvent.keyboard(
      "{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{Enter}",
    );
    await expect
      .poll(code, SOON)
      .toContain(
        'throw new WorkflowError(400, "No order");\n    }\n    try {\n    } catch {\n    }\n  }',
      );
  });

  it("names a part by its kind, numbered once the code has the name", async () => {
    const screen = await open();
    const addAtEnd = async () => {
      await screen
        .getByRole("button", {
          name: "Ajouter une partie à la fin du workflow",
          includeHidden: true,
        })
        .click();
      const menu = screen.getByRole("dialog", { name: "Ajouter à la fin du workflow" });
      await menu.getByRole("combobox", { name: "Filtrer les éléments" }).fill("code");
      return menu;
    };
    let menu = await addAtEnd();
    await userEvent.keyboard("{Enter}");
    await expect.poll(code, SOON).toContain("@Step()\n  async runCode() {}");
    await expect.element(menu).not.toBeInTheDocument();
    // Its row is there too: it moves the button at the end, and another would take the click.
    await expect
      .element(screen.getByRole("complementary", { name: "runCode · Étape de code" }), SOON)
      .toBeVisible();

    menu = await addAtEnd();
    await expect
      .element(menu.getByRole("region", { name: "Aperçu : Étape de code" }))
      .toMatchTextContent("Nom donné runCode2");
    await userEvent.keyboard("{Enter}");
    await expect.poll(code, SOON).toContain("await this.runCode();\n    await this.runCode2();");
    expect(code()).toContain("@Step()\n  async runCode2() {}");
  });

  it("adds at the end an emission of an event of its application, imported", async () => {
    const screen = await open();
    await screen
      .getByRole("button", { name: "Ajouter une partie à la fin du workflow", includeHidden: true })
      .click();
    const menu = screen.getByRole("dialog", { name: "Ajouter à la fin du workflow" });
    await menu.getByRole("option", { name: "Émettre", exact: true }).hover();
    const event = menu.getByRole("combobox", { name: "Événement" });
    // Only the events of its application: one of a shared package is not offered yet.
    expect(
      [...(event.element() as HTMLSelectElement).options].map((option) => option.value),
    ).toEqual(["order.paid", "order.shipped"]);
    await event.selectOptions("order.shipped");
    await expect
      .poll(() => codeIn(menu.getByRole("region", { name: "Aperçu : Émettre" })))
      .toBe("await emit(orderShippedEvent, {});");
    await menu.getByRole("option", { name: "Émettre", exact: true }).click();

    await expect.poll(code, SOON).toContain("await emit(orderShippedEvent, {});\n  }");
    expect(code()).toContain(
      'import { orderShippedEvent } from "#src/orders/events/order-shipped.event";',
    );
  });

  // The console read no emitter for an event a step « Émettre » sent: the decorator, which the
  // admin API describes the workflow from, did not say it (test of 2026-12-13).
  it("declares in the decorator the event a new emission sends", async () => {
    const screen = await open();
    await screen
      .getByRole("button", { name: "Ajouter une partie à la fin du workflow", includeHidden: true })
      .click();
    const menu = screen.getByRole("dialog", { name: "Ajouter à la fin du workflow" });
    await menu.getByRole("option", { name: "Émettre", exact: true }).hover();
    await menu.getByRole("combobox", { name: "Événement" }).selectOptions("order.shipped");
    await menu.getByRole("option", { name: "Émettre", exact: true }).click();

    await expect.poll(code, SOON).toContain("await emit(orderShippedEvent, {});\n  }");
    expect(code()).toContain(
      '@Workflow({ slug: "ship-order", trigger: { type: "manual" }, emits: ["order.shipped"] })',
    );
  });

  /** A workflow of the index an event starts, which emits `emits`. */
  const startedOn = (
    slug: string,
    event: string,
    emits: string[] = [],
    path = `apps/api/src/orders/workflows/${slug}.workflow.ts`,
  ) => ({
    kind: "workflow",
    path,
    at: AT,
    slug,
    version: 1,
    trigger: { type: "event", event },
    emits,
    waits: [],
  });

  it("launches another workflow of its application by emitting the event it starts on (V3-ajouter-etape)", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          startedOn("notify-carrier", "order.shipped"),
          startedOn("invoice-order", "order.paid"),
          // Started by an event of a package, by hand, or written in a package: not offered.
          startedOn("remind", "invoice.sent"),
          { ...startedOn("by-hand", "order.paid"), trigger: { type: "manual" } },
          startedOn("bill", "order.paid", [], "packages/billing/src/bill.workflow.ts"),
        ]),
      ),
    );
    const screen = await open();
    await screen
      .getByRole("button", { name: "Ajouter une partie à la fin du workflow", includeHidden: true })
      .click();
    const menu = screen.getByRole("dialog", { name: "Ajouter à la fin du workflow" });
    const project = menu.getByRole("group", { name: "Workflows du projet" });
    await expect.element(project).toBeVisible();
    expect(project.getByRole("option").elements().map(label)).toEqual([
      "invoice-order",
      "notify-carrier",
    ]);

    // « Lancer un workflow » chooses it in its preview.
    await menu.getByRole("option", { name: "Lancer un workflow", exact: true }).hover();
    const chosen = menu.getByRole("combobox", { name: "Workflow" });
    expect(
      [...(chosen.element() as HTMLSelectElement).options].map((option) => option.value),
    ).toEqual(["invoice-order", "notify-carrier"]);
    await chosen.selectOptions("notify-carrier");
    await expect
      .poll(() => codeIn(menu.getByRole("region", { name: "Aperçu : Lancer un workflow" })))
      .toBe("await emit(orderShippedEvent, {});");

    // Each one of the project in one click, its event said.
    const invoice = project.getByRole("option", { name: "invoice-order", exact: true });
    await invoice.hover();
    const preview = menu.getByRole("region", { name: "Aperçu : invoice-order" });
    await expect.element(preview).toMatchTextContent("en émettant order.paid,");
    await expect.poll(() => codeIn(preview)).toBe("await emit(orderPaidEvent, {});");
    await invoice.click();
    await expect.poll(code, SOON).toContain("await emit(orderPaidEvent, {});\n  }");
    expect(code()).toContain(
      'import { orderPaidEvent } from "#src/orders/events/order-paid.event";',
    );
  });

  it("leaves out a workflow whose event would start this one again, at any depth", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            kind: "event",
            path: "apps/api/src/orders/events/order-archived.event.ts",
            at: AT,
            declaredAs: "orderArchivedEvent",
            name: "order.archived",
            fields: ["order_id"],
          },
          // This one, as the index knows it: order.shipped starts it.
          startedOn("ship-order", "order.shipped", [], SHIP_ORDER),
          startedOn("notify-carrier", "order.shipped"),
          // order.paid starts it, which emits order.shipped: back to this one.
          startedOn("invoice-order", "order.paid", ["order.shipped"]),
          startedOn("archive-order", "order.archived"),
          // A loop of its own, which never comes back here: offered, and the search ends.
          startedOn("sweep", "order.archived", ["order.archived"]),
        ]),
      ),
    );
    const screen = await open();
    await screen
      .getByRole("button", { name: "Ajouter une partie à la fin du workflow", includeHidden: true })
      .click();
    const menu = screen.getByRole("dialog", { name: "Ajouter à la fin du workflow" });
    const project = menu.getByRole("group", { name: "Workflows du projet" });
    await expect.element(project).toBeVisible();
    expect(project.getByRole("option").elements().map(label)).toEqual(["archive-order", "sweep"]);
  });

  it("leaves out launching a workflow when none starts on an event of its application, without a word", async () => {
    const screen = await open();
    await screen
      .getByRole("button", { name: "Ajouter une partie à la fin du workflow", includeHidden: true })
      .click();
    const menu = screen.getByRole("dialog", { name: "Ajouter à la fin du workflow" });
    await expect.element(menu.getByRole("option", { name: "Dormir", exact: true })).toBeVisible();
    expect(menu.getByRole("group", { name: "Workflows du projet" }).query()).toBeNull();
    expect(
      menu.getByRole("option", { name: "Lancer un workflow", exact: true }).query(),
    ).toBeNull();
    // The owner's ask of 2026-12-09: the foot of the menu no longer lists what is left out.
    expect(menu.getByText(/^Pas ici/).query()).toBeNull();
  });

  /** A function of the index, its steps by method and parameters, provided by `modules`. */
  const provided = (
    slug: string,
    steps: Record<string, { name: string; type?: string }[]>,
    modules: string[],
    path = `apps/api/src/billing/functions/${slug}.function.ts`,
  ) => ({
    kind: "function",
    path,
    at: AT,
    declaredAs: `${slug.charAt(0).toUpperCase()}${slug.slice(1).replaceAll(/-(\w)/g, (_, next: string) => next.toUpperCase())}`,
    slug,
    steps: Object.entries(steps).map(([method, parameters]) => ({ method, at: AT, parameters })),
    modules,
  });

  it("calls a step of a function a module of this workflow provides, injected in its class (V3-ajouter-etape)", async () => {
    const ORDERS_MODULE = "apps/api/src/orders/orders.module.ts";
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          // This one, as the index knows it: the orders module provides it.
          {
            kind: "workflow",
            path: SHIP_ORDER,
            at: AT,
            declaredAs: "ShipOrderWorkflow",
            slug: "ship-order",
            version: 1,
            trigger: { type: "manual" },
            emits: [],
            waits: [],
            modules: [ORDERS_MODULE],
          },
          provided("invoices", { send: [{ name: "orderId", type: "string" }], remind: [] }, [
            "apps/api/src/billing/billing.module.ts",
            ORDERS_MODULE,
          ]),
          provided("carrier-labels", { print: [] }, [ORDERS_MODULE]),
          // Provided by another module only, or written in a package: not offered.
          provided("refunds", { pay: [] }, ["apps/api/src/billing/billing.module.ts"]),
          provided("audit", { log: [] }, [ORDERS_MODULE], "packages/audit/src/audit.function.ts"),
        ]),
      ),
    );
    const screen = await open();
    await screen
      .getByRole("button", { name: "Ajouter une partie à la fin du workflow", includeHidden: true })
      .click();
    const menu = screen.getByRole("dialog", { name: "Ajouter à la fin du workflow" });
    const project = menu.getByRole("group", { name: "Fonctions du projet" });
    await expect.element(project).toBeVisible();
    expect(project.getByRole("option").elements().map(label)).toEqual([
      "carrier-labels.print",
      "invoices.remind",
      "invoices.send",
    ]);

    // « Appeler une fonction » chooses it in its preview; its field is its slug, camelCased, and
    // the preview shows the constructor that injects it.
    await menu.getByRole("option", { name: "Appeler une fonction", exact: true }).hover();
    const chosen = menu.getByRole("combobox", { name: "Fonction" });
    await expect.element(chosen).toHaveValue("carrier-labels.print");
    await expect
      .poll(() => codeIn(menu.getByRole("region", { name: "Aperçu : Appeler une fonction" })))
      .toBe(
        "constructor(private readonly carrierLabels: CarrierLabels) {}\n\nawait this.carrierLabels.print();",
      );
    await chosen.selectOptions("invoices.remind");
    await expect
      .poll(() => codeIn(menu.getByRole("region", { name: "Aperçu : Appeler une fonction" })))
      .toBe("constructor(private readonly invoices: Invoices) {}\n\nawait this.invoices.remind();");

    // Each step in one click: injected, imported, then its drawer gives its inputs.
    const send = project.getByRole("option", { name: "invoices.send", exact: true });
    await send.hover();
    const preview = menu.getByRole("region", { name: "Aperçu : invoices.send" });
    await expect.element(preview).toMatchTextContent("sous la clé invoices.send.");
    await expect
      .poll(() => codeIn(preview))
      .toBe("constructor(private readonly invoices: Invoices) {}\n\nawait this.invoices.send();");
    await send.click();
    await expect.poll(code, SOON).toContain("    await this.invoices.send();\n  }");
    expect(code()).toContain(
      "export class ShipOrderWorkflow {\n  constructor(private readonly invoices: Invoices) {}\n",
    );
    expect(code()).toContain(
      'import { Invoices } from "#src/billing/functions/invoices.function";',
    );
    const inputs = screen
      .getByRole("complementary", { name: "send · Fonction" })
      .getByRole("region", { name: "Entrées" });
    await expect
      .element(inputs.getByRole("group", { name: "orderId", exact: true }), SOON)
      .toBeVisible();
  });

  it("offers to create a function when no module of this workflow provides one", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          provided("invoices", { send: [] }, ["apps/api/src/billing/billing.module.ts"]),
        ]),
      ),
    );
    const screen = await open();
    await screen
      .getByRole("button", { name: "Ajouter une partie à la fin du workflow", includeHidden: true })
      .click();
    const menu = screen.getByRole("dialog", { name: "Ajouter à la fin du workflow" });
    await expect.element(menu.getByRole("option", { name: "Dormir", exact: true })).toBeVisible();
    expect(menu.getByRole("group", { name: "Fonctions du projet" }).query()).toBeNull();
    // The kind stays (owner's ask, 2026-12-09): chosen, it creates the function to call.
    await menu.getByRole("combobox", { name: "Filtrer les éléments" }).fill("Appeler une");
    const preview = menu.getByRole("region", { name: "Aperçu : Appeler une fonction" });
    await expect
      .element(
        preview.getByText(
          "Aucun module de ce workflow ne fournit encore de fonction : créez-en une, l'élément appellera sa première étape, run.",
        ),
      )
      .toBeVisible();
    await expect.element(preview.getByRole("button", { name: "Nouvelle fonction…" })).toBeVisible();
    expect(menu.getByText(/^Pas ici/).query()).toBeNull();
  });

  it("leaves out what cannot go there, without a word at its foot", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf(INDEXED.filter((element) => !element.path.startsWith("apps/"))),
      ),
    );
    const screen = await open(LEGACY_SYNC);
    await screen
      .getByRole("button", { name: "Ajouter une partie à la fin du workflow", includeHidden: true })
      .click();
    const menu = screen.getByRole("dialog", { name: "Ajouter à la fin du workflow" });
    await expect.element(menu.getByRole("option", { name: "Dormir", exact: true })).toBeVisible();
    for (const name of ["Appel HTTP", "Étape de code"]) {
      expect(menu.getByRole("option", { name, exact: true }).query(), name).toBeNull();
    }
    // The owner's ask of 2026-12-09: the foot of the menu no longer lists what is left out, and
    // what lacks only its event stays, to create it.
    expect(menu.getByText(/^Pas ici/).query()).toBeNull();
    for (const name of ["Émettre", "Attendre un événement"]) {
      await expect.element(menu.getByRole("option", { name, exact: true })).toBeVisible();
    }
  });

  it("adds at the end of a workflow that answers before what it returns", async () => {
    const screen = await open(REFUND_ORDER);
    await screen
      .getByRole("button", { name: "Ajouter une partie à la fin du workflow", includeHidden: true })
      .click();
    const menu = screen.getByRole("dialog", { name: "Ajouter à la fin du workflow" });
    await menu.getByRole("option", { name: "Étape de code", exact: true }).click();

    await expect
      .poll(code, SOON)
      .toContain("    }\n    await this.runCode();\n    return { refunded: true };");
  });

  it("adds between two rows from the « + » the pointer shows, and at the end of a block", async () => {
    const screen = await open();
    const between = screen.getByRole("button", {
      name: "Ajouter une partie après label",
      includeHidden: true,
    });
    await expect.element(between).toBeInTheDocument();
    // Out of sight until the pointer comes, and out of the way of the keyboard and of a screen
    // reader: they have the « + » of the chosen row.
    const plus = () => getComputedStyle(between.element().lastElementChild as Element).opacity;
    expect(plus()).toBe("0");
    expect(between.element().getAttribute("tabindex")).toBe("-1");
    expect(
      screen.getByRole("button", { name: "Ajouter une partie après label" }).query(),
    ).toBeNull();
    await between.hover();
    await expect.poll(plus).toBe("1");
    await between.click();
    await screen
      .getByRole("dialog", { name: "Ajouter après label" })
      .getByRole("option", { name: "Dormir", exact: true })
      .click();
    await expect
      .poll(code, SOON)
      .toContain(
        'await this.label();\n        await sleep("1h", { key: "pause" });\n        await sleep("1h", { key: "cool_down" });',
      );

    // After the last part of a block: in it.
    await screen
      .getByRole("button", { name: "Ajouter une partie après cool_down", includeHidden: true })
      .click();
    await screen
      .getByRole("dialog", { name: "Ajouter après cool_down" })
      .getByRole("option", { name: "Étape de code", exact: true })
      .click();
    await expect
      .poll(code, SOON)
      .toContain(
        'await sleep("1h", { key: "cool_down" });\n        await this.runCode();\n      } catch {',
      );

    // After the block, on the same edge: left of the indent of what it holds.
    await screen
      .getByRole("button", { name: "Ajouter une partie après shipping", includeHidden: true })
      .click({ position: { x: 9, y: 5 } });
    await screen
      .getByRole("dialog", { name: "Ajouter après shipping" })
      .getByRole("option", { name: "Étape de code", exact: true })
      .click();
    await expect.poll(code, SOON).toContain("    });\n    await this.runCode2();\n    if (");
  });

  it("shows the two « + » of the chosen row, which Tab reaches, and Entrée opens the menu", async () => {
    const screen = await open();
    const row = screen.getByRole("button", { name: /^label Appel HTTP/ });
    await row.click();
    const above = screen.getByRole("button", {
      name: "Ajouter une partie dans Essayer d'Essayer",
    });
    const below = screen.getByRole("button", { name: "Ajouter une partie après label" });
    for (const plus of [above, below]) {
      await expect.element(plus).toHaveAttribute("tabindex", "0");
      await expect
        .poll(() => getComputedStyle(plus.element().lastElementChild as Element).opacity)
        .toBe("1");
    }
    // The others stay out of the way of the keyboard.
    expect(
      screen
        .getByRole("button", { name: "Ajouter une partie après cool_down", includeHidden: true })
        .element()
        .getAttribute("tabindex"),
    ).toBe("-1");
    (row.element() as HTMLElement).focus();
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect.element(above).toHaveFocus();
    await userEvent.keyboard("{Tab}{Tab}");
    await expect.element(below).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const menu = screen.getByRole("dialog", { name: "Ajouter après label" });
    await expect
      .element(menu.getByRole("combobox", { name: "Filtrer les éléments" }))
      .toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(menu).not.toBeInTheDocument();
    await expect.element(below).toHaveFocus();
  });

  it("adds in a branch with no part from its place, « Sinon » before it", async () => {
    const screen = await open();
    const sinon = screen.getByRole("button", { name: /^Ajouter dans Sinon d/ });
    await expect.element(sinon).toMatchTextContent("Ajouter dans Sinon");
    await sinon.click();
    await screen
      .getByRole("dialog", { name: /^Ajouter dans Sinon d/ })
      .getByRole("option", { name: "Étape de code", exact: true })
      .click();
    await expect.poll(code, SOON).toMatch(/\} else \{\n\s+await this\.runCode\(\);\n\s+\}/);
  });

  it("adds in a workflow with no part, from a button whose name holds its words", async () => {
    chargeOrder = CHARGE.replace("    await this.charge();\n", "");
    const screen = await open(CHARGE_ORDER);
    // What a screen reader says holds what is shown, so the button is found by its words too.
    const add = screen.getByRole("button", { name: "Ajouter une partie au début du workflow" });
    await expect.element(add).toMatchTextContent("Ajouter une partie");
    await add.click();
    await screen
      .getByRole("dialog", { name: "Ajouter au début du workflow" })
      .getByRole("option", { name: "Étape de code", exact: true })
      .click();
    await expect
      .poll(code, SOON)
      .toMatch(/async run\(input: \{ order_id: string \}\) \{\n\s+await this\.runCode\(\);\n\s+\}/);
  });

  it("offers no « + » after a Rendre or an Échouer, nor in what undoes a step", async () => {
    const screen = await open(REFUND_ORDER);
    await expect
      .element(
        screen.getByRole("button", {
          name: "Ajouter une partie à la fin du workflow",
          includeHidden: true,
        }),
      )
      .toBeInTheDocument();
    expect(
      screen
        .getByRole("button", { name: "Ajouter une partie après Rendre", includeHidden: true })
        .query(),
    ).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Ajouter une partie après 404", includeHidden: true })
        .query(),
    ).toBeNull();
    await screen.getByRole("button", { name: "Déplier Pour défaire : cancelRefund" }).click();
    await expect.element(screen.getByRole("button", { name: /^cancelRefund/ })).toBeVisible();
    expect(
      screen
        .getByRole("button", { name: "Ajouter une partie après cancelRefund", includeHidden: true })
        .query(),
    ).toBeNull();
  });

  it("renames a part from its row, on a double-click or F2: Entrée keeps, Échap gives up", async () => {
    const screen = await open();
    const row = screen.getByRole("button", { name: /^label Appel HTTP/ });
    // On its name: the first click opens the drawer, which leaves the row where it is.
    await row.dblClick({ position: { x: 60, y: 20 } });
    const field = screen.getByRole("textbox", { name: "Nouveau nom de label" });
    await expect.element(field).toHaveFocus();
    // Chosen as by a click: its drawer is open.
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    await expect.element(drawer).toBeVisible();
    await field.fill("print");
    // Échap is the field's: the drawer stays.
    await userEvent.keyboard("{Escape}");
    await expect.element(field).not.toBeInTheDocument();
    await expect.element(row).toHaveFocus();
    await expect.element(drawer).toBeVisible();
    expect(code()).toContain("await this.label();");

    // A name the code cannot take is said under it, the field kept.
    await userEvent.keyboard("{F2}");
    await expect.element(field).toHaveFocus();
    await field.fill("2x");
    await userEvent.keyboard("{Enter}");
    await expect.element(field, SOON).toHaveAttribute("aria-invalid", "true");
    await expect.element(field).toHaveAccessibleDescription(/.+/);
    expect(code()).toContain("await this.label();");

    await field.fill("print");
    await userEvent.keyboard("{Enter}");
    await expect.poll(code, SOON).toContain("await this.print();");
    expect(code()).toContain("async print() {");
    await expect
      .element(screen.getByRole("button", { name: /^print Appel HTTP/ }), SOON)
      .toHaveFocus();
    await expect
      .element(screen.getByRole("complementary", { name: "print · Appel HTTP" }))
      .toBeVisible();
  });

  it("says why when the writer fails, and the menu still closes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const screen = await open();
    await screen
      .getByRole("button", { name: "Ajouter une partie à la fin du workflow", includeHidden: true })
      .click();
    const menu = screen.getByRole("dialog", { name: "Ajouter à la fin du workflow" });
    // The rows come first, and lack a table here: Si is a part the writer writes at once.
    await menu.getByRole("option", { name: "Si", exact: true }).hover();
    await expect.element(menu.getByRole("region", { name: "Aperçu : Si" })).toBeVisible();
    // Once the menu shows what each kind writes: the part added is the one the writer fails on.
    vi.mocked(elementIndex.editWorkflow).mockImplementationOnce(() => {
      throw new Error("A bug of the writer");
    });
    await userEvent.keyboard("{Enter}");
    await expect
      .element(menu.getByRole("alert"), SOON)
      .toHaveTextContent("Cette modification n'a pas pu s'écrire : faites-la dans la vue Code.");
    await userEvent.keyboard("{Escape}");
    await expect.element(menu).not.toBeInTheDocument();
  });

  it("renames a step, its method and its calls, the drawer kept on it", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    await screen.getByRole("textbox", { name: "Identifiant" }).fill("print");
    await userEvent.keyboard("{Enter}");

    await expect.poll(code, SOON).toContain("await this.print();");
    expect(code()).toContain("async print() {");
    await expect
      .element(screen.getByRole("button", { name: /^print Appel HTTP/ }), SOON)
      .toBeVisible();
    const drawer = screen.getByRole("complementary", { name: "print · Appel HTTP" });
    await expect.element(drawer).toBeVisible();
  });

  it("adds a part once the rename the click left lands, where the menu says", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    await screen.getByRole("textbox", { name: "Identifiant" }).fill("printed_label");
    // The click leaves the field, which renames the step: the end button waits for it.
    await screen
      .getByRole("button", { name: "Ajouter une partie à la fin du workflow", includeHidden: true })
      .click();
    const menu = screen.getByRole("dialog", { name: "Ajouter à la fin du workflow" });
    const sleep = menu.getByRole("option", { name: "Dormir", exact: true });
    await expect.element(sleep, SOON).not.toHaveAttribute("aria-disabled");
    await sleep.click();

    await expect.element(menu, SOON).not.toBeInTheDocument();
    await expect.poll(code, SOON).toContain('await sleep("1h", { key: "pause" });\n  }');
    expect(code()).toContain("await this.printed_label();");
  });

  it("adds after a part the click that opened the menu renamed", async () => {
    const release = holdFormat();
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    await screen.getByRole("textbox", { name: "Identifiant" }).fill("print");
    // The click leaves the field, which renames the step: the menu opens on it as `label`.
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    await expect.poll(() => formatRequests, SOON).toBe(1);
    const menu = screen.getByRole("dialog", { name: "Ajouter après label" });
    const sleep = menu.getByRole("option", { name: "Dormir", exact: true });
    // While the rename is on its way, the menu says the part waits for it.
    await expect.element(sleep).toHaveAttribute("aria-disabled", "true");
    await expect
      .element(menu.getByRole("status"))
      .toHaveTextContent("Une modification s'écrit : l'ajout attend qu'elle finisse.");
    release();
    await expect.poll(code, SOON).toContain("await this.print();");
    await expect.element(sleep, SOON).not.toHaveAttribute("aria-disabled");
    await sleep.click();

    await expect.element(menu, SOON).not.toBeInTheDocument();
    await expect
      .poll(code, SOON)
      .toContain('await this.print();\n        await sleep("1h", { key: "pause" });');
  });

  it("moves the focus into the confirmation of a removal, and back when it is not made", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    const remove = () => drawer.getByRole("button", { name: "Supprimer", exact: true });
    await remove().click();
    const asked = drawer.getByRole("group", { name: "Supprimer cette partie" });
    // The safe choice first.
    await expect
      .poll(() => document.activeElement)
      .toBe(asked.getByRole("button", { name: "Annuler" }).element());
    // Échap there cancels it, and leaves the drawer open.
    await userEvent.keyboard("{Escape}");
    await expect.element(asked).not.toBeInTheDocument();
    await expect.element(drawer).toBeVisible();
    await expect.poll(() => document.activeElement).toBe(remove().element());

    await remove().click();
    await asked.getByRole("button", { name: "Annuler" }).click();
    await expect.poll(() => document.activeElement).toBe(remove().element());

    // Refused: said, and the focus back on Supprimer.
    vi.mocked(elementIndex.editWorkflow).mockImplementationOnce(() => ({
      refused: "Cette partie ne se supprime pas ici.",
    }));
    await remove().click();
    await drawer.getByRole("button", { name: "Oui, supprimer" }).click();
    await expect
      .element(drawer.getByRole("alert"), SOON)
      .toHaveTextContent("Cette partie ne se supprime pas ici.");
    await expect.poll(() => document.activeElement).toBe(remove().element());
    expect(code()).toContain("await this.label();");
  });
});

/** The editor at a workflow, in the organigramme. */
const openChart = (path = SHIP_ORDER) => {
  setPreferences({ editorView: "organigram" });
  return renderApp(`/projects/boutique/editor?path=${path}`, { keepPreferences: true });
};

/** The middle of a box, from left to right. */
const middleOf = (box: DOMRect) => box.left + box.width / 2;

describe("the « + » of the organigramme (P8)", () => {
  it("adds between two nodes from the « + » on their wire, and under the last of a frame", async () => {
    const screen = await openChart();
    const between = screen.getByRole("button", {
      name: "Ajouter une partie après label",
      includeHidden: true,
    });
    await expect.element(between).toBeInTheDocument();
    // Out of sight until the pointer comes, and out of the way of the keyboard and of a screen
    // reader: they have the « + » of the chosen node.
    const plus = () => getComputedStyle(between.element().lastElementChild as Element).opacity;
    expect(plus()).toBe("0");
    expect(between.element().getAttribute("tabindex")).toBe("-1");
    expect(
      screen.getByRole("button", { name: "Ajouter une partie après label" }).query(),
    ).toBeNull();
    // On the wire between the two nodes, in its middle.
    const above = screen
      .getByRole("button", { name: /^label Appel HTTP/ })
      .element()
      .getBoundingClientRect();
    const below = screen
      .getByRole("button", { name: /^cool_down Dormir/ })
      .element()
      .getBoundingClientRect();
    const gap = between.element().getBoundingClientRect();
    expect(gap.top).toBeGreaterThanOrEqual(above.bottom);
    expect(gap.bottom).toBeLessThanOrEqual(below.top);
    expect(Math.abs(middleOf(gap) - middleOf(above))).toBeLessThan(2);
    await between.hover();
    await expect.poll(plus).toBe("1");
    await between.click();
    await screen
      .getByRole("dialog", { name: "Ajouter après label" })
      .getByRole("option", { name: "Dormir", exact: true })
      .click();
    await expect
      .poll(code, SOON)
      .toContain(
        'await this.label();\n        await sleep("1h", { key: "pause" });\n        await sleep("1h", { key: "cool_down" });',
      );

    // Under the last node of a frame: in it.
    await screen
      .getByRole("button", { name: "Ajouter une partie après cool_down", includeHidden: true })
      .click();
    await screen
      .getByRole("dialog", { name: "Ajouter après cool_down" })
      .getByRole("option", { name: "Étape de code", exact: true })
      .click();
    await expect
      .poll(code, SOON)
      .toContain(
        'await sleep("1h", { key: "cool_down" });\n        await this.runCode();\n      } catch {',
      );
  });

  it("shows the two « + » of the chosen node, which Tab reaches, and Entrée opens the menu", async () => {
    const screen = await openChart();
    const node = screen.getByRole("button", { name: /^label Appel HTTP/ });
    await node.click();
    const above = screen.getByRole("button", {
      name: "Ajouter une partie dans Essayer d'Essayer",
    });
    const below = screen.getByRole("button", { name: "Ajouter une partie après label" });
    for (const plus of [above, below]) {
      await expect.element(plus).toHaveAttribute("tabindex", "0");
      await expect
        .poll(() => getComputedStyle(plus.element().lastElementChild as Element).opacity)
        .toBe("1");
    }
    // The others stay out of the way of the keyboard.
    expect(
      screen
        .getByRole("button", { name: "Ajouter une partie après cool_down", includeHidden: true })
        .element()
        .getAttribute("tabindex"),
    ).toBe("-1");
    (node.element() as HTMLElement).focus();
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect.element(above).toHaveFocus();
    await userEvent.keyboard("{Tab}{Tab}");
    await expect.element(below).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    const menu = screen.getByRole("dialog", { name: "Ajouter après label" });
    await expect
      .element(menu.getByRole("combobox", { name: "Filtrer les éléments" }))
      .toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(menu).not.toBeInTheDocument();
    await expect.element(below).toHaveFocus();
  });

  it("adds in a branch with no part from the box in its place, « Sinon » above it", async () => {
    const screen = await openChart();
    const sinon = screen.getByRole("button", { name: /^Ajouter dans Sinon d/ });
    await expect.element(sinon).toMatchTextContent("Ajouter dans Sinon");
    // Where parts are added, the branch says where its first goes rather than « rien ».
    expect(screen.getByText("Sinon : rien").query()).toBeNull();
    await sinon.click();
    await screen
      .getByRole("dialog", { name: /^Ajouter dans Sinon d/ })
      .getByRole("option", { name: "Étape de code", exact: true })
      .click();
    await expect.poll(code, SOON).toMatch(/\} else \{\n\s+await this\.runCode\(\);\n\s+\}/);
  });

  it("adds in a workflow with no part from the box in its place, named with its words", async () => {
    chargeOrder = CHARGE.replace("    await this.charge();\n", "");
    const screen = await openChart(CHARGE_ORDER);
    const add = screen.getByRole("button", { name: "Ajouter une partie au début du workflow" });
    await expect.element(add).toMatchTextContent("Ajouter une partie");
    await add.click();
    await screen
      .getByRole("dialog", { name: "Ajouter au début du workflow" })
      .getByRole("option", { name: "Étape de code", exact: true })
      .click();
    await expect
      .poll(code, SOON)
      .toMatch(/async run\(input: \{ order_id: string \}\) \{\n\s+await this\.runCode\(\);\n\s+\}/);
  });

  it("offers no « + » after a Rendre or an Échouer, nor in what undoes a step", async () => {
    const screen = await openChart(REFUND_ORDER);
    await expect
      .element(
        screen.getByRole("button", {
          name: "Ajouter une partie à la fin du workflow",
          includeHidden: true,
        }),
      )
      .toBeInTheDocument();
    for (const name of ["Ajouter une partie après Rendre", "Ajouter une partie après 404"]) {
      expect(screen.getByRole("button", { name, includeHidden: true }).query()).toBeNull();
    }
    await screen.getByRole("button", { name: /^Pour défaire : cancelRefund/ }).click();
    await expect.element(screen.getByRole("group", { name: "Pour défaire" })).toBeVisible();
    expect(
      screen
        .getByRole("button", { name: "Ajouter une partie après cancelRefund", includeHidden: true })
        .query(),
    ).toBeNull();
  });

  it("has no « + » on a protected branch", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment) =>
              environment.name === "Production"
                ? { ...environment, branch: "main", protected: true }
                : environment,
            ),
          },
        ],
      }),
    );
    const screen = await openChart();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    await expect.element(drawer.getByText(/^Lecture seule : branche protégée/)).toBeVisible();
    await expect.element(screen.getByText("Sinon : rien")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Ajouter une partie", includeHidden: true }).query(),
    ).toBeNull();
    expect(screen.getByRole("button", { name: /^Ajouter dans/ }).query()).toBeNull();
  });
});

describe("an edit on its way when the pane goes", () => {
  it("is saved in the draft of its file, and said", async () => {
    const release = holdFormat();
    const screen = await open();
    await screen.getByRole("button", { name: /^cool_down Dormir/ }).click();
    await screen.getByRole("textbox", { name: "Durée" }).fill("2h");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formatRequests, SOON).toBe(1);

    await screen.router.navigate({
      to: "/projects/$project/editor",
      params: { project: "boutique" },
      search: { path: REFUND_ORDER },
    });
    await expect
      .element(screen.getByRole("button", { name: /^refund Étape de code/ }), SOON)
      .toBeVisible();
    release();

    await expect
      .poll(() => saves.at(-1), SOON)
      .toContain('await sleep("2h", { key: "cool_down" });');
    await expect
      .element(
        screen.getByText("Modification enregistrée dans le brouillon de ship-order.workflow.ts."),
      )
      .toBeInTheDocument();
  });

  it("says so when it could not be written", async () => {
    const release = holdFormat();
    const screen = await open();
    await screen.getByRole("button", { name: /^cool_down Dormir/ }).click();
    await screen.getByRole("textbox", { name: "Durée" }).fill("2h");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formatRequests, SOON).toBe(1);
    // Typed in the code meanwhile: the edit no longer fits it.
    await screen.getByRole("button", { name: "Code", exact: true }).click();
    await userEvent.click(document.querySelector(".cm-content")!);
    await userEvent.keyboard("x");

    await screen.router.navigate({
      to: "/projects/$project/editor",
      params: { project: "boutique" },
      search: { path: REFUND_ORDER },
    });
    await expect.poll(code, SOON).toContain('slug: "refund-order"');
    release();

    await expect
      .element(
        screen.getByText(
          "Une modification de ship-order.workflow.ts n'a pas pu s'écrire : Le code a changé pendant la modification : réessayez.",
        ),
        SOON,
      )
      .toBeInTheDocument();
  });
});

describe("a protected branch", () => {
  it("shows the settings read only, with neither adding nor removing", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment) =>
              environment.name === "Production"
                ? { ...environment, branch: "main", protected: true }
                : environment,
            ),
          },
        ],
      }),
    );
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    await expect.element(drawer.getByText(/^Lecture seule : branche protégée/)).toBeVisible();
    await expect.element(drawer.getByRole("textbox", { name: "Essais" })).toBeDisabled();
    // A choice is said disabled, to the keyboard too.
    await expect
      .element(drawer.getByRole("button", { name: "Continuer avec une valeur" }))
      .toHaveAttribute("aria-disabled", "true");
    expect(drawer.getByRole("button", { name: "Supprimer" }).query()).toBeNull();
    expect(drawer.getByRole("button", { name: "Ajouter après" }).query()).toBeNull();
    // No « + » in the pile, between its rows or in an empty branch.
    expect(
      screen.getByRole("button", { name: "Ajouter une partie", includeHidden: true }).query(),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Ajouter dans Sinon" }).query()).toBeNull();
    // Nor a name to change from its row.
    (screen.getByRole("button", { name: /^label Appel HTTP/ }).element() as HTMLElement).focus();
    await userEvent.keyboard("{F2}");
    expect(screen.getByRole("textbox", { name: "Nouveau nom de label" }).query()).toBeNull();
    // Its values are read only: still read in full, reached with the keyboard.
    await expect.element(drawer.getByRole("combobox", { name: "Méthode" })).toBeDisabled();
    const address = drawer
      .getByRole("group", { name: "Adresse", exact: true })
      .getByRole("textbox");
    await expect.element(address).toHaveAttribute("readonly");
    await expect.element(address).not.toBeDisabled();
    expect(drawer.getByRole("button", { name: "Ajouter un champ" }).query()).toBeNull();
    // Échap there closes the drawer: there is nothing to put back.
    address.element().focus();
    await userEvent.keyboard("{Escape}");
    await expect.element(drawer).not.toBeInTheDocument();

    // The condition of an if is there whole, as the code writes it, and once.
    await screen.getByRole("button", { name: /^input\.order_id est vide Si/ }).click();
    const test = screen.getByRole("complementary", { name: /· Si$/ });
    await expect.element(test.getByText('input.order_id === ""', { exact: true })).toBeVisible();
    expect(test.getByRole("group", { name: "Condition", exact: true }).query()).toBeNull();
    expect(test.getByRole("textbox").query()).toBeNull();
    // Nothing to set there: no section that would only say it is read only.
    expect(test.getByRole("region", { name: "Réglages" }).query()).toBeNull();
  });

  it("shows the code of a block read only, read in full and reached with the keyboard", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment) =>
              environment.name === "Production"
                ? { ...environment, branch: "main", protected: true }
                : environment,
            ),
          },
        ],
      }),
    );
    const screen = await open(COUNT_ORDER);
    await screen.getByRole("button", { name: /^Code let total = 0;/ }).click();
    const drawer = screen.getByRole("complementary", { name: "Code · Code" });
    await expect.element(drawer.getByText(/^Lecture seule : branche protégée/)).toBeVisible();
    const field = drawer.getByRole("textbox", { name: "Code" });
    await expect.element(field).toHaveValue(COUNT_CODE);
    await expect.element(field).toHaveAttribute("readonly");
    await expect.element(field).not.toBeDisabled();
    // No word on how to write what cannot be written.
    expect(drawer.getByText(/Ctrl Entrée/).query()).toBeNull();
    (field.element() as HTMLElement).focus();
    await userEvent.keyboard("{Escape}");
    await expect.element(drawer).not.toBeInTheDocument();
  });

  it("keeps − and + of the attempts and the unit of a duration disabled", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment) =>
              environment.name === "Production"
                ? { ...environment, branch: "main", protected: true }
                : environment,
            ),
          },
        ],
      }),
    );
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    await expect.element(drawer.getByText(/^Lecture seule : branche protégée/)).toBeVisible();
    await expect.element(drawer.getByRole("button", { name: "Un essai de plus" })).toBeDisabled();
    await expect.element(drawer.getByRole("button", { name: "Un essai de moins" })).toBeDisabled();
    await expect
      .element(drawer.getByRole("combobox", { name: "Délai entre les essais : unité" }))
      .toBeDisabled();

    await screen.getByRole("button", { name: /^cool_down Dormir/ }).click();
    const sleep = screen.getByRole("complementary", { name: "cool_down · Dormir" });
    await expect.element(sleep.getByRole("textbox", { name: "Durée" })).toBeDisabled();
    await expect.element(sleep.getByRole("combobox", { name: "Durée : unité" })).toBeDisabled();
  });
});

describe("a value given again as the code says it", () => {
  it("writes nothing when a fixed value is given again as the same expression", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    const address = drawer.getByRole("group", { name: "Adresse", exact: true });
    await address.getByRole("button", { name: "Expression" }).click();
    const field = address.getByRole("textbox");
    await expect.element(field).toHaveValue('"https://carrier.example/labels"');
    await field.click();
    await userEvent.keyboard("{Enter}");
    // Given the time a write would take to be asked.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(formatRequests).toBe(0);
  });
});

describe("how an edit made meanwhile moves the offsets of the next", () => {
  const BASE = "0123456789";

  it("moves what follows a change, keeps what precedes it, and loses what it replaced", () => {
    const map = throughChanges([{ from: 2, to: 4, insert: "abcd" }]);
    expect(map(1)).toBe(1);
    expect(map(4)).toBe(6);
    expect(map(8)).toBe(10);
    expect(map(2)).toBeUndefined();
    expect(map(3)).toBeUndefined();
    // Something inserted where a part starts goes before it.
    expect(throughChanges([{ from: 5, to: 5, insert: "xy" }])(5)).toBe(7);
  });

  it("reads the formatter's change from its two texts", () => {
    const map = throughText(BASE, "01xx23456789");
    expect(map(1)).toBe(1);
    expect(map(2)).toBe(4);
    expect(throughText("0123", "0ab3")(2)).toBeUndefined();
  });

  it("finds a part again in the formatted text when the formatter changed above and below it", () => {
    const before = `${UNTIDY}\n`;
    const startsIn = (text: string) => {
      const workflow = elementIndex
        .readFile(SHIP_ORDER, text)
        .elements.find((element) => element.kind === "workflow");
      const starts: number[] = [];
      const visit = (nodes: elementIndex.OutlineNode[]) => {
        for (const node of nodes) {
          starts.push(node.at.from);
          if (node.kind === "group" || node.kind === "for") visit(node.body);
          if (node.kind === "try") visit([...node.try, ...node.catch, ...node.finally]);
          if (node.kind === "if") visit([...node.checks, ...node.whenTrue, ...node.whenFalse]);
          if (node.kind === "step") visit(node.undo);
        }
      };
      visit(workflow?.kind === "workflow" ? workflow.outline : []);
      return starts;
    };
    const parts = startsIn(before);
    expect(parts.length).toBeGreaterThan(5);
    // The two texts share neither the line of the import nor the end: nothing between is kept.
    expect(parts.map(throughText(before, TEXT)).every((at) => at === undefined)).toBe(true);
    const map = throughFormat(SHIP_ORDER, before, TEXT);
    expect(parts.map(map)).toEqual(startsIn(TEXT));
    // What is not where a part starts is still lost.
    expect(map(before.indexOf("carrier.example"))).toBeUndefined();
  });

  it("carries an edit over those that landed since it was read, and not over typing", () => {
    const landed = [
      { base: BASE, next: `ab${BASE}`, map: throughText(BASE, `ab${BASE}`) },
      { base: `ab${BASE}`, next: `ab${BASE}c`, map: throughText(`ab${BASE}`, `ab${BASE}c`) },
    ];
    expect(carry(landed, BASE, `ab${BASE}c`)?.(3)).toBe(5);
    expect(carry(landed, BASE, BASE)?.(3)).toBe(3);
    // The text changed otherwise: by typing.
    expect(carry(landed, BASE, `ab${BASE}cd`)).toBeUndefined();
    expect(carry(landed, "typed", `ab${BASE}c`)).toBeUndefined();
  });

  it("moves each offset an edit names, and gives up when its part went", () => {
    const map = (offset: number) => (offset === 0 ? undefined : offset + 10);
    expect(moveEdit({ kind: "remove", at: 4, undo: true }, map)).toEqual({
      kind: "remove",
      at: 14,
      undo: true,
    });
    const part = { kind: "try" } as const;
    expect(moveEdit({ kind: "insert", place: { after: 2 }, part }, map)).toEqual({
      kind: "insert",
      place: { after: 12 },
      part,
    });
    expect(moveEdit({ kind: "insert", place: { first: 3, branch: "catch" }, part }, map)).toEqual({
      kind: "insert",
      place: { first: 13, branch: "catch" },
      part,
    });
    expect(moveEdit({ kind: "insert", place: { last: "run" }, part }, map)).toEqual({
      kind: "insert",
      place: { last: "run" },
      part,
    });
    expect(moveEdit({ kind: "remove", at: 0 }, map)).toBeUndefined();
  });

  it("leaves a column constrained as it is, named by its table and its name (J23)", () => {
    const map = (offset: number) => offset + 10;
    const constraints = {
      kind: "column-constraints",
      table: 0,
      column: "heures",
      constraints: { min: { value: 0 } },
      from: {},
    } as const;
    expect(moveEdit(constraints, map)).toEqual(constraints);
    const unique = { kind: "column-unique", table: 1, column: "code", unique: true } as const;
    expect(moveEdit(unique, map)).toEqual(unique);
    // So is what it takes by default (K9).
    const fallback = { kind: "column-default", table: 1, column: "code", default: "A" } as const;
    expect(moveEdit(fallback, map)).toEqual(fallback);
  });

  it("moves a rule added to a field with it, and leaves one on all the fields as it is (G3)", () => {
    const map = (offset: number) => (offset === 0 ? undefined : offset + 10);
    const rule = { kind: "rule-add", check: "isSmall", message: "" } as const;
    expect(moveEdit({ ...rule, on: { at: 4, code: "z.int()" } }, map)).toEqual({
      ...rule,
      on: { at: 14, code: "z.int()" },
    });
    expect(moveEdit({ ...rule, on: { event: 0 } }, map)).toEqual({ ...rule, on: { event: 0 } });
    expect(moveEdit({ ...rule, on: { at: 0, code: "z.int()" } }, map)).toBeUndefined();
    // A rule changed or taken off is named by its place, as a field is.
    expect(moveEdit({ kind: "rule-remove", at: 4, code: ".refine(isSmall)" }, map)).toEqual({
      kind: "rule-remove",
      at: 14,
      code: ".refine(isSmall)",
    });
  });
});

describe("the drawer writes the values of a part (V3-valeur)", () => {
  /**
   * The emission of SHIP_ORDER, its drawer open: its field order_id is input.order_id. In the page
   * a test has `opened`, if any: a second one beside it would have the same buttons.
   */
  const emission = async (opened?: Awaited<ReturnType<typeof open>>) => {
    const screen = opened ?? (await open());
    await screen.getByRole("button", { name: /^Émettre/ }).click();
    const drawer = screen.getByRole("complementary", { name: "Émettre · Émettre" });
    const sent = drawer.getByRole("region", { name: "Données envoyées" });
    const orderId = sent.getByRole("group", { name: "order_id", exact: true });
    await expect.element(orderId.getByRole("combobox")).toHaveValue("input.order_id");
    return { screen, drawer, sent, orderId };
  };

  it("writes the condition of an if, and refuses a name the code does not have there", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^input\.order_id est vide Si/ }).click();
    const drawer = screen.getByRole("complementary", { name: /· Si$/ });
    const condition = drawer.getByRole("group", { name: "Condition", exact: true });
    await expect
      .element(condition.getByRole("button", { name: "Expression" }))
      .toHaveAttribute("aria-pressed", "true");
    const field = condition.getByRole("textbox");
    await expect.element(field).toHaveValue('input.order_id === ""');

    await field.fill("input.order_id.length === 0");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain("if (input.order_id.length === 0) {");
    // Read again before the next edit (saved a moment after): the field shows what the code says.
    await expect.poll(() => saves.at(-1), SOON).toContain("if (input.order_id.length === 0) {");
    expect(formats).toHaveLength(1);

    await condition.getByRole("button", { name: "Référence" }).click();
    await condition.getByRole("combobox").fill("order.paid");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(drawer.getByText("La condition : order n'est pas un nom connu à cet endroit."), SOON)
      .toBeVisible();
    expect(formats).toHaveLength(1);
  });

  it("opens the Code view at the condition from « Ouvrir dans le code », and at the value of a field", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^input\.order_id est vide Si/ }).click();
    const drawer = screen.getByRole("complementary", { name: /· Si$/ });
    await drawer
      .getByRole("group", { name: "Condition", exact: true })
      .getByRole("button", { name: "Ouvrir dans le code" })
      .click();
    await expect.element(drawer).not.toBeInTheDocument();
    // `if (input.order_id === "")`: the caret before `input`.
    await expect.element(screen.getByText("Ln 16, Col 9")).toBeVisible();
    expect(getPreferences().editorView).toBe("code");

    await screen.getByRole("button", { name: "Pile", exact: true }).click();
    const { orderId } = await emission(screen);
    await orderId.getByRole("button", { name: "Expression" }).click();
    await orderId.getByRole("button", { name: "Ouvrir dans le code" }).click();
    // `{ order_id: input.order_id }` of the emission: the caret before its value.
    await expect.element(screen.getByText("Ln 13, Col 51")).toBeVisible();
    expect(formatRequests).toBe(0);
  });

  it("puts a value back on the first Échap, and closes the drawer on the next", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^input\.order_id est vide Si/ }).click();
    const drawer = screen.getByRole("complementary", { name: /· Si$/ });
    const field = drawer
      .getByRole("group", { name: "Condition", exact: true })
      .getByRole("textbox");
    await field.fill("input.order_id.len");
    await userEvent.keyboard("{Escape}");
    await expect.element(field).toHaveValue('input.order_id === ""');
    await expect.element(drawer).toBeVisible();
    expect(document.activeElement).toBe(field.element());
    // Again, the value as the code says: as in a field of the settings, it closes the drawer.
    await userEvent.keyboard("{Escape}");
    await expect.element(drawer).not.toBeInTheDocument();
    expect(formatRequests).toBe(0);
  });

  it("puts back on Échap a kind chosen and not written, then closes the drawer", async () => {
    const { drawer, orderId } = await emission();
    await orderId.getByRole("button", { name: "Valeur fixe" }).click();
    await orderId.getByRole("textbox").click();
    await userEvent.keyboard("{Escape}");
    await expect
      .element(orderId.getByRole("button", { name: "Référence" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect.element(drawer).toBeVisible();
    orderId.getByRole("combobox").element().focus();
    await userEvent.keyboard("{Escape}");
    await expect.element(drawer).not.toBeInTheDocument();
    expect(formatRequests).toBe(0);
  });

  it("writes yes given back while no is written: the last one given", async () => {
    const { orderId } = await emission();
    await orderId.getByRole("button", { name: "Valeur fixe" }).click();
    await orderId.getByRole("combobox", { name: "order_id : son type" }).selectOptions("boolean");
    await expect.poll(() => saves.at(-1), SOON).toContain("{ order_id: true }");
    const release = holdFormat();
    await orderId.getByRole("button", { name: "Non", exact: true }).click();
    await expect.poll(() => formatRequests, SOON).toBe(2);
    await orderId.getByRole("button", { name: "Oui", exact: true }).click();
    release();

    await expect.poll(() => formats.length, SOON).toBe(3);
    expect(formats.map((text) => /failed", \{ order_id: (\w+) \}/.exec(text)?.[1])).toEqual([
      "true",
      "false",
      "true",
    ]);
    await expect.poll(() => saves.at(-1), SOON).toContain("{ order_id: true }");
    await expect
      .element(orderId.getByRole("button", { name: "Oui", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
  });

  it("writes null chosen again while yes or no is written", async () => {
    const { orderId } = await emission();
    await orderId.getByRole("button", { name: "Valeur fixe" }).click();
    const type = orderId.getByRole("combobox", { name: "order_id : son type" });
    await type.selectOptions("null");
    await expect.poll(() => saves.at(-1), SOON).toContain("{ order_id: null }");
    const release = holdFormat();
    await type.selectOptions("boolean");
    await expect.poll(() => formatRequests, SOON).toBe(2);
    await type.selectOptions("null");
    release();

    await expect.poll(() => formats.length, SOON).toBe(3);
    expect(formats.at(-1)).toContain("{ order_id: null }");
    await expect.poll(() => saves.at(-1), SOON).toContain("{ order_id: null }");
  });

  it("closes the list of names on Échap, then puts the reference back", async () => {
    const { screen, drawer, orderId } = await emission();
    const field = orderId.getByRole("combobox");
    await field.fill("in");
    await expect.element(screen.getByRole("option", { name: /^input/ }).first()).toBeVisible();
    await userEvent.keyboard("{Escape}");
    // The list only.
    expect(document.querySelector("[role=option]")).toBeNull();
    await expect.element(field).toHaveValue("in");
    await expect.element(drawer).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(field).toHaveValue("input.order_id");
    await expect.element(drawer).toBeVisible();
    // A name that is in no list: nothing is open, nothing hidden; Échap puts it back too.
    await field.fill("zzz");
    expect(document.querySelector("[role=listbox]")).toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.element(field).toHaveValue("input.order_id");
    await expect.element(drawer).toBeVisible();
    // The reference as the code says it, the list closed: Échap closes the drawer.
    await userEvent.keyboard("{Escape}");
    await expect.element(drawer).not.toBeInTheDocument();
    expect(formatRequests).toBe(0);
  });

  it("writes only the name picked with the keyboard", async () => {
    const { orderId } = await emission();
    const field = orderId.getByRole("combobox");
    await field.fill("input");
    await expect.element(orderId.getByRole("combobox")).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('await emit("shipping.failed", { order_id: input });');
    // Saved a moment later: a second write would have come before.
    await expect.poll(() => saves.at(-1), SOON).toContain("{ order_id: input }");
    expect(formats).toHaveLength(1);
    expect(document.querySelector("[role=alert]")).toBeNull();
  });

  it("writes nothing when « Valeur fixe » is chosen and its field left untouched", async () => {
    const { orderId } = await emission();
    await orderId.getByRole("button", { name: "Valeur fixe" }).click();
    await orderId.getByRole("textbox").click();
    await userEvent.keyboard("{Tab}");
    // An expression of the same code is not written either.
    await orderId.getByRole("button", { name: "Expression" }).click();
    await orderId.getByRole("textbox").click();
    await userEvent.keyboard("{Tab}");
    await orderId.getByRole("button", { name: "Valeur fixe" }).click();
    await orderId.getByRole("textbox").fill("x");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('await emit("shipping.failed", { order_id: "x" });');
    expect(formats).toHaveLength(1);
  });

  it("keeps the focus in a value the code reads back as another kind", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^input\.order_id est vide Si/ }).click();
    const drawer = screen.getByRole("complementary", { name: /· Si$/ });
    const condition = drawer.getByRole("group", { name: "Condition", exact: true });
    await condition.getByRole("textbox").fill("input.order_id");
    await userEvent.keyboard("{Enter}");
    // A name: read back as a reference.
    await expect
      .element(condition.getByRole("button", { name: "Référence" }), SOON)
      .toHaveAttribute("aria-pressed", "true");
    expect(document.activeElement).toBe(condition.getByRole("combobox").element());
    expect(formats).toHaveLength(1);
  });

  it("chooses the type of a fixed value with the keyboard, written when it is left, and yes or no", async () => {
    const { orderId } = await emission();
    await orderId.getByRole("button", { name: "Valeur fixe" }).click();
    const type = orderId.getByRole("combobox", { name: "order_id : son type" });
    await type.click();
    await userEvent.keyboard("{Escape}");
    // The arrows move the choice, at each key on Windows: nothing is written yet.
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    await expect.element(type).toHaveValue("null");
    expect(formatRequests).toBe(0);
    await userEvent.keyboard("{Tab}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('await emit("shipping.failed", { order_id: null });');
    expect(formats).toHaveLength(1);

    await type.selectOptions("boolean");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('await emit("shipping.failed", { order_id: true });');
    expect(formats).toHaveLength(2);
    await orderId.getByRole("button", { name: "Non", exact: true }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('await emit("shipping.failed", { order_id: false });');
    expect(formats).toHaveLength(3);
  });

  it("sets, adds and takes off the fields of what an emission sends, the focus kept", async () => {
    const { sent, orderId } = await emission();

    // A fixed value, written as a string.
    await orderId.getByRole("button", { name: "Valeur fixe" }).click();
    await orderId.getByRole("textbox").fill("x");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('await emit("shipping.failed", { order_id: "x" });');
    await expect.element(orderId.getByRole("textbox"), SOON).toHaveValue("x");
    expect(formats).toHaveLength(1);

    // Added, then cancelled: the focus goes to the name, then back to the button.
    const add = sent.getByRole("button", { name: "Ajouter un champ" });
    await add.click();
    const name = sent.getByRole("textbox", { name: "Nom du champ" });
    expect(document.activeElement).toBe(name.element());
    await sent.getByRole("button", { name: "Annuler" }).click();
    expect(document.activeElement).toBe(add.element());

    // A new field: named, then given its value; the event offers no name, so no list hides the
    // rest of the drawer.
    await add.click();
    await name.fill("reason");
    const reason = sent.getByRole("group", { name: "reason", exact: true });
    await reason.getByRole("button", { name: "Valeur fixe" }).click();
    await reason.getByRole("textbox").fill("late");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('await emit("shipping.failed", { order_id: "x", reason: "late" });');
    await expect
      .element(sent.getByRole("button", { name: "Retirer le champ reason" }), SOON)
      .toBeVisible();
    expect(sent.getByRole("textbox", { name: "Nom du champ" }).query()).toBeNull();
    expect(formats).toHaveLength(2);
    // In the field it now is.
    expect(document.activeElement).toBe(reason.getByRole("textbox").element());

    await sent.getByRole("button", { name: "Retirer le champ reason" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('await emit("shipping.failed", { order_id: "x" });');
    await expect.element(reason, SOON).not.toBeInTheDocument();
    expect(formats).toHaveLength(3);
    // Its row gone, the focus goes to the field before it, none being after.
    expect(document.activeElement).toBe(
      sent.getByRole("button", { name: "Retirer le champ order_id" }).element(),
    );
  });

  it("gives a field of the event its own control as a fixed value: yes or no, a value of its list, a date (P15)", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            kind: "event",
            path: "apps/api/src/orders/events/shipping-failed.event.ts",
            at: AT,
            declaredAs: "shippingFailedEvent",
            name: "shipping.failed",
            fields: ["order_id", "retry", "reason", "on"],
            schema: {
              fields: [
                { name: "order_id", type: "text", format: "uuid", code: "z.uuid()", at: AT },
                { name: "retry", type: "boolean", code: "z.boolean()", at: AT },
                {
                  name: "reason",
                  type: "enum",
                  values: ["carrier", "address"],
                  code: 'z.enum(["carrier", "address"])',
                  at: AT,
                },
                { name: "on", type: "text", format: "date", code: "z.iso.date()", at: AT },
              ],
            },
          },
        ]),
      ),
    );
    const { sent } = await emission();
    const add = sent.getByRole("button", { name: "Ajouter un champ" });
    // Named as the event names it: its control follows the name typed.
    const named = async (field: string) => {
      await add.click();
      await sent.getByRole("combobox", { name: "Nom du champ" }).fill(field);
      return sent.getByRole("group", { name: field, exact: true });
    };

    // A yes or no opens as one, neither given: a click writes it.
    const retry = await named("retry");
    await expect
      .element(retry.getByRole("button", { name: "Valeur fixe" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(retry.getByRole("combobox", { name: "retry : son type" }))
      .toHaveValue("boolean");
    await expect
      .element(retry.getByRole("button", { name: "Oui" }))
      .toHaveAttribute("aria-pressed", "false");
    await expect
      .element(retry.getByRole("button", { name: "Non" }))
      .toHaveAttribute("aria-pressed", "false");
    expect(formats).toHaveLength(0);
    await retry.getByRole("button", { name: "Non" }).click();
    await expect.poll(() => formats.at(-1), SOON).toContain("retry: false");
    expect(formats).toHaveLength(1);

    // A list of values: its values to pick, the first one picked written.
    const reason = await named("reason");
    await expect
      .element(reason.getByRole("combobox", { name: "reason : son type" }))
      .toHaveValue("enum");
    const choice = reason.getByRole("combobox", { name: "reason", exact: true });
    await expect
      .poll(() => [...choice.element().querySelectorAll("option")].map((option) => option.text))
      .toEqual(["Choisir une valeur", "carrier", "address"]);
    await choice.selectOptions("address");
    await expect.poll(() => formats.at(-1), SOON).toContain('reason: "address"');
    // Read back, it shows in its list.
    await expect
      .element(
        sent
          .getByRole("group", { name: "reason", exact: true })
          .getByRole("combobox", { name: "reason", exact: true }),
        SOON,
      )
      .toHaveValue("address");
    expect(formats).toHaveLength(2);

    // A text written as a day: a field of a date, written on Entrée.
    const on = await named("on");
    const day = on.getByLabelText("on", { exact: true });
    await expect.element(day).toHaveAttribute("type", "date");
    await day.fill("2026-12-08");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain('on: "2026-12-08"');
    expect(formats).toHaveLength(3);
  });

  it("refuses to add a field the object already has", async () => {
    const { sent } = await emission();
    await sent.getByRole("button", { name: "Ajouter un champ" }).click();
    await sent.getByRole("textbox", { name: "Nom du champ" }).fill("order_id");
    const added = sent.getByRole("group", { name: "order_id", exact: true }).last();
    await added.getByRole("button", { name: "Valeur fixe" }).click();
    await added.getByRole("textbox").fill("x");
    await userEvent.keyboard("{Enter}");
    await expect.element(sent.getByText("Ce champ existe déjà."), SOON).toBeVisible();
    expect(formatRequests).toBe(0);
    expect(code()).toContain("{ order_id: input.order_id }");
  });

  it("offers the names the code has there, and writes the one picked", async () => {
    const { screen, orderId } = await emission();
    const field = orderId.getByRole("combobox");
    await field.fill("in");
    const option = screen.getByRole("option", { name: /^input/ });
    await expect.element(option).toBeVisible();
    // The group of the names, not the card of the settings kept behind their tab.
    await expect
      .element(screen.getByRole("listbox").getByText("Entrée", { exact: true }))
      .toBeVisible();
    await option.click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('await emit("shipping.failed", { order_id: input });');
    expect(formats).toHaveLength(1);
  });

  // An event the file imports had no type beside its name (TB-10, #462).
  it("says what an event the file imports is, as it has no type written", async () => {
    shipOrder = TEXT.replace(
      'import { httpRequest } from "@repo/workflow/runtime";',
      'import { httpRequest } from "@repo/workflow/runtime";\nimport { orderShippedEvent } from "#src/orders/events/order-shipped.event";',
    );
    const { screen, orderId } = await emission();
    await orderId.getByRole("combobox").fill("orderS");
    const option = screen.getByRole("option", { name: /^orderShippedEvent/ });
    await expect.element(option).toHaveTextContent("orderShippedEventévénement");
  });

  it("offers the fields of the input when run takes it whole, not of a name taken out of it", async () => {
    const screen = await open(WATCH_ORDER);
    await screen.getByRole("button", { name: /Émettre/ }).click();
    const drawer = screen.getByRole("complementary", { name: /· Émettre$/ });
    const field = drawer
      .getByRole("group", { name: "order_id", exact: true })
      .getByRole("combobox");
    await field.fill("input.");
    await expect.element(screen.getByRole("option", { name: "input.order_id" })).toBeVisible();
  });

  it("offers no field of a name taken out of the input", async () => {
    watchOrder = WATCH.replace(
      "run(input: { order_id: string })",
      "run({ order_id }: { order_id: string })",
    ).replace("{ order_id: input.order_id }", "{ order_id: order_id }");
    const screen = await open(WATCH_ORDER);
    await screen.getByRole("button", { name: /Émettre/ }).click();
    const drawer = screen.getByRole("complementary", { name: /· Émettre$/ });
    const field = drawer
      .getByRole("group", { name: "order_id", exact: true })
      .getByRole("combobox");
    await field.fill("order");
    await expect
      .element(screen.getByRole("option", { name: "order_id", exact: true }))
      .toBeVisible();
    expect(screen.getByRole("option", { name: "order_id.order_id" }).query()).toBeNull();
  });

  it("shows read only a condition that calls a step", async () => {
    const screen = await open(WATCH_ORDER);
    await screen.getByRole("button", { name: /Si/ }).first().click();
    const drawer = screen.getByRole("complementary", { name: /· Si$/ });
    await expect.element(drawer.getByText("await this.paid()", { exact: true })).toBeVisible();
    expect(drawer.getByRole("group", { name: "Condition", exact: true }).query()).toBeNull();
  });

  it("shows read only a condition that calls a step with a key read as code", async () => {
    watchOrder = WATCH.replace(
      "if (await this.paid())",
      "if (await step(input.order_id, async () => true))",
    ).replace("import { emit, Step }", "import { emit, step, Step }");
    const screen = await open(WATCH_ORDER);
    await screen.getByRole("button", { name: /Si/ }).first().click();
    const drawer = screen.getByRole("complementary", { name: /· Si$/ });
    await expect
      .element(drawer.getByText("await step(input.order_id, async () => true)", { exact: true }))
      .toBeVisible();
    expect(drawer.getByRole("group", { name: "Condition", exact: true }).query()).toBeNull();
  });

  it("says a method and options written in code, and leaves them to the Code view", async () => {
    const screen = await open(WATCH_ORDER);
    await screen.getByRole("button", { name: /^post Appel HTTP/ }).click();
    const post = screen.getByRole("complementary", { name: "post · Appel HTTP" });
    await expect.element(post.getByText(/^Écrit en code : verb/)).toBeVisible();
    expect(post.getByRole("combobox", { name: "Méthode" }).query()).toBeNull();
    // The address is still written here.
    await expect
      .element(post.getByRole("group", { name: "Adresse", exact: true }).getByRole("textbox"))
      .toHaveValue("https://carrier.example/a");

    await screen.getByRole("button", { name: /^send Appel HTTP/ }).click();
    const send = screen.getByRole("complementary", { name: "send · Appel HTTP" });
    await expect
      .element(send.getByText(/^Ses options sont écrites en code : options/))
      .toBeVisible();
    expect(send.getByRole("group", { name: "Adresse", exact: true }).query()).toBeNull();
  });

  it("adds what a wait matches, from the fields of its event", async () => {
    const screen = await open(REFUND_ORDER);
    await screen.getByRole("button", { name: /^shipped Attendre/ }).click();
    const drawer = screen.getByRole("complementary", { name: "shipped · Attendre" });
    const match = drawer.getByRole("region", { name: "Correspondance" });
    await match.getByRole("button", { name: "Ajouter un champ" }).click();
    // The event's first field is offered.
    await expect
      .element(match.getByRole("combobox", { name: "Nom du champ" }))
      .toHaveValue("order_id");
    const value = match.getByRole("group", { name: "order_id", exact: true });
    await value.getByRole("combobox").fill("input.order_id");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        'await waitFor(orderShippedEvent, { key: "shipped", timeout: 60000, match: { order_id: input.order_id } });',
      );
    expect(formats).toHaveLength(1);
  });

  it("offers the fields of the event the wait names, not of another event of the same local name", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        HttpResponse.json({
          branch: "main",
          head: HEAD,
          truncated: false,
          problems: [],
          elements: [
            {
              kind: "event",
              path: "apps/api/src/billing/events/order-archived.event.ts",
              at: { from: 0, to: 10, line: 1, endLine: 1 },
              declaredAs: "orderShippedEvent",
              name: "order.archived",
              fields: ["archived_at"],
            },
            {
              kind: "event",
              path: "apps/api/src/orders/events/order-shipped.event.ts",
              at: { from: 0, to: 10, line: 1, endLine: 1 },
              declaredAs: "orderShippedEvent",
              name: "order.shipped",
              fields: ["order_id"],
            },
          ],
        }),
      ),
    );
    const screen = await open(REFUND_ORDER);
    await screen.getByRole("button", { name: /^shipped Attendre/ }).click();
    const match = screen
      .getByRole("complementary", { name: "shipped · Attendre" })
      .getByRole("region", { name: "Correspondance" });
    await match.getByRole("button", { name: "Ajouter un champ" }).click();
    await expect
      .element(match.getByRole("combobox", { name: "Nom du champ" }))
      .toHaveValue("order_id");
  });

  // A name typed went after the one offered: `order_idtracking` (test of 2026-12-13).
  it("puts a field name typed in place of the one it offers", async () => {
    const screen = await open(REFUND_ORDER);
    await screen.getByRole("button", { name: /^shipped Attendre/ }).click();
    const match = screen
      .getByRole("complementary", { name: "shipped · Attendre" })
      .getByRole("region", { name: "Correspondance" });
    await match.getByRole("button", { name: "Ajouter un champ" }).click();
    const name = match.getByRole("combobox", { name: "Nom du champ" });
    await expect.element(name).toHaveValue("order_id");
    await expect.element(name).toHaveFocus();
    await userEvent.keyboard("tracking");
    await expect.element(name).toHaveValue("tracking");
  });

  it("writes the method, the address and the body of an HTTP step, with the names of its method", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    await drawer.getByRole("combobox", { name: "Méthode" }).selectOptions("PUT");
    await expect.poll(() => formats.at(-1), SOON).toContain('method: "PUT"');
    expect(formats).toHaveLength(1);

    const address = drawer.getByRole("group", { name: "Adresse", exact: true });
    await expect
      .element(address.getByRole("textbox"))
      .toHaveValue("https://carrier.example/labels");
    await address.getByRole("textbox").fill("https://carrier.example/v2/labels");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('url: "https://carrier.example/v2/labels"');
    // Read again before the next edit.
    await expect
      .element(screen.getByRole("button", { name: /^label Appel HTTP PUT .*v2\/labels/ }), SOON)
      .toBeVisible();
    expect(formats).toHaveLength(2);

    // A name neither label() nor run has. (Run's input is given to label() since J13.)
    await address.getByRole("button", { name: "Référence" }).click();
    await address.getByRole("combobox").fill("nowhere.order_id");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(drawer.getByText("L'adresse : nowhere n'est pas un nom connu à cet endroit."), SOON)
      .toBeVisible();
    expect(formats).toHaveLength(2);

    const body = drawer.getByRole("region", { name: "Corps" });
    await body.getByRole("button", { name: "Ajouter un champ" }).click();
    await body.getByRole("textbox", { name: "Nom du champ" }).fill("weight");
    const weight = body.getByRole("group", { name: "weight", exact: true });
    await weight.getByRole("button", { name: "Valeur fixe" }).click();
    await weight.getByRole("combobox", { name: "weight : son type" }).selectOptions("number");
    // Not a number: said here, before the writer.
    await weight.getByRole("textbox").fill("2.5kg");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(
        weight.getByText("Un nombre s'écrit en chiffres, avec une virgule ou un point : 2,5."),
      )
      .toBeVisible();
    await weight.getByRole("textbox").fill("12345678901234567890");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(weight.getByText("Ce nombre est trop grand : écrivez-le en expression."))
      .toBeVisible();
    expect(formats).toHaveLength(2);
    // A comma, as written in French.
    await weight.getByRole("textbox").fill("2,5");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain("body: { weight: 2.5 }");
    expect(formats).toHaveLength(3);
  });

  it("writes the body of an HTTP step as JSON, nested, then takes it off (V2-organigramme)", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    const body = drawer.getByRole("region", { name: "Corps" });
    const sides = body.getByRole("group", { name: "Édition du corps" });
    // No body yet: it opens on its fields.
    await expect
      .element(sides.getByRole("button", { name: "Champs" }))
      .toHaveAttribute("aria-pressed", "true");
    await sides.getByRole("button", { name: "JSON" }).click();
    const code = body.getByRole("textbox", { name: "Corps en JSON" });
    await expect.element(code).toHaveValue("");

    // Not closed: said by the writer, and nothing is written.
    await code.fill("{ parcel: { weight: 2.5 }");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect
      .element(body.getByText("Le corps : l'expression ne se lit pas."), SOON)
      .toBeVisible();
    expect(formats).toHaveLength(0);

    await code.fill('{ parcel: { weight: 2.5 }, tags: ["fragile"] }');
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('body: { parcel: { weight: 2.5 }, tags: ["fragile"] }');
    expect(formats).toHaveLength(1);
    // Read again: one field a line, as the fields side has them.
    await expect
      .element(code, SOON)
      .toHaveValue('{\n  parcel: { weight: 2.5 },\n  tags: ["fragile"],\n}');
    await sides.getByRole("button", { name: "Champs" }).click();
    await expect.element(body.getByRole("group", { name: "parcel", exact: true })).toBeVisible();
    await expect.element(body.getByRole("group", { name: "tags", exact: true })).toBeVisible();

    // Emptied, then left: the request sends no body.
    await sides.getByRole("button", { name: "JSON" }).click();
    await code.fill("");
    await userEvent.keyboard("{Tab}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('httpRequest({ method: "POST", url: "https://carrier.example/labels" })');
    expect(formats).toHaveLength(2);
  });

  it("opens the body of an HTTP step on its JSON side when fields cannot say it", async () => {
    shipOrder = TEXT.replace(
      'url: "https://carrier.example/labels" }',
      'url: "https://carrier.example/labels", body: ["fragile"] }',
    );
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const body = screen
      .getByRole("complementary", { name: "label · Appel HTTP" })
      .getByRole("region", { name: "Corps" });
    await expect
      .element(body.getByRole("textbox", { name: "Corps en JSON" }))
      .toHaveValue('["fragile"]');
    await body
      .getByRole("group", { name: "Édition du corps" })
      .getByRole("button", { name: "Champs" })
      .click();
    await expect
      .element(body.getByText("Le corps n'est pas écrit champ par champ : modifiez-le en JSON."))
      .toBeVisible();
    expect(formats).toHaveLength(0);
  });

  it("writes what an emission sends and the headers of a request as JSON (V2-organigramme)", async () => {
    const { screen, sent } = await emission();
    await sent
      .getByRole("group", { name: "Édition des données envoyées" })
      .getByRole("button", { name: "JSON" })
      .click();
    const data = sent.getByRole("textbox", { name: "Données envoyées en JSON" });
    await expect.element(data).toHaveValue("{\n  order_id: input.order_id,\n}");
    await data.fill('{ order_id: input.order_id, retry: { after: "1h" } }');
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        'await emit("shipping.failed", { order_id: input.order_id, retry: { after: "1h" } });',
      );
    expect(formats).toHaveLength(1);
    await expect
      .element(data, SOON)
      .toHaveValue('{\n  order_id: input.order_id,\n  retry: { after: "1h" },\n}');
    // Emptied, then left: an emission still sends something.
    await data.fill("");
    await userEvent.keyboard("{Tab}");
    await expect.poll(() => formats.at(-1), SOON).toContain('await emit("shipping.failed", {});');
    expect(formats).toHaveLength(2);
    await expect.element(data, SOON).toHaveValue("{}");

    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const headers = screen
      .getByRole("complementary", { name: "label · Appel HTTP" })
      .getByRole("region", { name: "En-têtes" });
    await headers
      .getByRole("group", { name: "Édition des en-têtes" })
      .getByRole("button", { name: "JSON" })
      .click();
    await headers.getByRole("textbox", { name: "En-têtes en JSON" }).fill('{ Accept: "text/csv" }');
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        'httpRequest({ method: "POST", url: "https://carrier.example/labels", headers: { Accept: "text/csv" } })',
      );
    expect(formats).toHaveLength(3);
  });

  it("writes what a wait matches as JSON (V2-organigramme)", async () => {
    const screen = await open(REFUND_ORDER);
    await screen.getByRole("button", { name: /^shipped Attendre/ }).click();
    const match = screen
      .getByRole("complementary", { name: "shipped · Attendre" })
      .getByRole("region", { name: "Correspondance" });
    await match
      .getByRole("group", { name: "Édition de la correspondance" })
      .getByRole("button", { name: "JSON" })
      .click();
    const code = match.getByRole("textbox", { name: "Correspondance en JSON" });
    await expect.element(code).toHaveValue("");
    await code.fill("{ order_id: input.order_id }");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        'await waitFor(orderShippedEvent, { key: "shipped", timeout: 60000, match: { order_id: input.order_id } });',
      );
    expect(formats).toHaveLength(1);
  });

  it("opens what an emission sends on its JSON side when fields cannot say it", async () => {
    shipOrder = TEXT.replace(
      'emit("shipping.failed", { order_id: input.order_id })',
      'emit("shipping.failed", input)',
    );
    const screen = await open();
    await screen.getByRole("button", { name: /^Émettre/ }).click();
    const sent = screen
      .getByRole("complementary", { name: "Émettre · Émettre" })
      .getByRole("region", { name: "Données envoyées" });
    await expect
      .element(sent.getByRole("textbox", { name: "Données envoyées en JSON" }))
      .toHaveValue("input");
    await sent
      .getByRole("group", { name: "Édition des données envoyées" })
      .getByRole("button", { name: "Champs" })
      .click();
    await expect
      .element(
        sent.getByText("Ces données ne sont pas écrites champ par champ : modifiez-les en JSON."),
      )
      .toBeVisible();
    expect(formats).toHaveLength(0);
  });

  it("writes the inputs of a step's call under its parameters, with the names of the call's place", async () => {
    chargeOrder = CHARGE.replace(
      "await this.charge();",
      "await this.charge(input.order_id);",
    ).replace("async charge() {}", "async charge(orderId: string, amount?: number) {}");
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^charge Étape de code/ }).click();
    const drawer = screen.getByRole("complementary", { name: "charge · Étape de code" });
    const inputs = drawer.getByRole("region", { name: "Entrées" });
    const orderId = inputs.getByRole("group", { name: "orderId", exact: true });
    await expect.element(orderId.getByRole("combobox")).toHaveValue("input.order_id");
    await expect.element(orderId.getByRole("combobox")).toHaveAccessibleDescription("Type string");

    // Left out by the call: given after the last input.
    const amount = inputs.getByRole("group", { name: "amount", exact: true });
    await expect.element(amount.getByRole("combobox")).toHaveValue("");
    await amount.getByRole("button", { name: "Valeur fixe" }).click();
    await amount.getByRole("combobox", { name: "amount : son type" }).selectOptions("number");
    await amount.getByRole("textbox").fill("250");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("await this.charge(input.order_id, 250);");
    await expect.poll(() => saves.at(-1), SOON).toContain("this.charge(input.order_id, 250)");
    expect(formats).toHaveLength(1);

    // The parameter is a name of the method, not of the place of the call.
    await orderId.getByRole("combobox").fill("orderId");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(
        drawer.getByText("L'entrée orderId : orderId n'est pas un nom connu à cet endroit."),
        SOON,
      )
      .toBeVisible();
    expect(formats).toHaveLength(1);
  });

  it("shows the inputs of a function by their place, and inputs written otherwise as code", async () => {
    chargeOrder = CHARGE.replace(
      'import { Step } from "@repo/workflow";',
      'import { Step } from "@repo/workflow";\nimport { Invoices } from "#src/billing/functions/invoices.function";',
    )
      .replace(
        "  async run(",
        "  constructor(private readonly invoices: Invoices) {}\n\n  async run(",
      )
      .replace(
        "await this.charge();",
        "await this.invoices.send(input.order_id);\n    await this.charge(...[input.order_id]);",
      )
      .replace("async charge() {}", "async charge(orderId: string) {}");
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^send Fonction/ }).click();
    const sent = screen
      .getByRole("complementary", { name: "send · Fonction" })
      .getByRole("region", { name: "Entrées" });
    await expect
      .element(
        sent.getByText(
          "Par leur place : les noms des paramètres sont dans le fichier de la fonction.",
        ),
      )
      .toBeVisible();
    const first = sent.getByRole("group", { name: "Entrée 1", exact: true });
    await expect.element(first.getByRole("combobox")).toHaveValue("input.order_id");
    await first.getByRole("button", { name: "Expression" }).click();
    await first.getByRole("textbox").fill("input.order_id.trim()");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("await this.invoices.send(input.order_id.trim());");

    await screen.getByRole("button", { name: /^charge Étape de code/ }).click();
    const charged = screen
      .getByRole("complementary", { name: "charge · Étape de code" })
      .getByRole("region", { name: "Entrées" });
    await expect
      .element(
        charged.getByText("Écrit en code : (...[input.order_id]). Modifiez-les dans la vue Code."),
      )
      .toBeVisible();
    await expect.element(charged.getByRole("group")).not.toBeInTheDocument();
  });

  it("names the inputs of a function's step by the parameters the index knows, and gives one the call leaves out", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            kind: "function",
            path: "apps/api/src/billing/functions/invoices.function.ts",
            at: AT,
            declaredAs: "Invoices",
            slug: "invoices",
            steps: [
              {
                method: "send",
                at: AT,
                parameters: [
                  { name: "orderId", type: "string" },
                  { name: "copies", type: "number" },
                ],
              },
            ],
          },
        ]),
      ),
    );
    chargeOrder = CHARGE.replace(
      'import { Step } from "@repo/workflow";',
      'import { Step } from "@repo/workflow";\nimport { Invoices } from "#src/billing/functions/invoices.function";',
    )
      .replace(
        "  async run(",
        "  constructor(private readonly invoices: Invoices) {}\n\n  async run(",
      )
      .replace("await this.charge();", "await this.invoices.send();");
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^send Fonction/ }).click();
    const inputs = screen
      .getByRole("complementary", { name: "send · Fonction" })
      .getByRole("region", { name: "Entrées" });
    const orderId = inputs.getByRole("group", { name: "orderId", exact: true });
    await expect.element(orderId.getByRole("combobox")).toHaveValue("");
    await expect.element(orderId.getByRole("combobox")).toHaveAccessibleDescription("Type string");
    await expect
      .element(inputs.getByRole("group", { name: "copies", exact: true }))
      .toBeInTheDocument();
    await expect.element(inputs.getByText(/^Par leur place/)).not.toBeInTheDocument();

    await orderId.getByRole("combobox").fill("input.order_id");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("await this.invoices.send(input.order_id);");
  });

  it("gives an input the control of the type of its parameter: yes or no, a text of its union, a Date, a number (P15)", async () => {
    chargeOrder = CHARGE.replace(
      "await this.charge();",
      'await this.charge(input.order_id, false, "low");',
    ).replace(
      "async charge() {}",
      'async charge(orderId: string, express: boolean, priority: "low" | "high", at?: Date, copies?: number) {}',
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^charge Étape de code/ }).click();
    const inputs = screen
      .getByRole("complementary", { name: "charge · Étape de code" })
      .getByRole("region", { name: "Entrées" });

    // A yes or no shows as one, and a click writes the other.
    const express = inputs.getByRole("group", { name: "express", exact: true });
    await expect
      .element(express.getByRole("button", { name: "Non" }))
      .toHaveAttribute("aria-pressed", "true");
    await express.getByRole("button", { name: "Oui" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('await this.charge(input.order_id, true, "low");');

    // A text of the union shows in its list, and another picked is written.
    const priority = inputs
      .getByRole("group", { name: "priority", exact: true })
      .getByRole("combobox", { name: "priority", exact: true });
    await expect.element(priority, SOON).toHaveValue("low");
    await expect
      .poll(() => [...priority.element().querySelectorAll("option")].map((option) => option.text))
      .toEqual(["low", "high"]);
    await priority.selectOptions("high");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('await this.charge(input.order_id, true, "high");');

    // A Date the call leaves out: the field of a moment, written new Date("…Z") after the last.
    const at = inputs.getByRole("group", { name: "at", exact: true });
    await expect
      .element(at.getByRole("combobox", { name: "at : son type" }), SOON)
      .toHaveValue("moment");
    await at.getByRole("textbox", { name: "at", exact: true }).fill("2026-12-09T18:05");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        'await this.charge(input.order_id, true, "high", new Date("2026-12-09T18:05:00Z"));',
      );

    // A number has no control of its own: a reference to give, and Nombre once fixed.
    const copies = inputs.getByRole("group", { name: "copies", exact: true });
    await expect
      .element(copies.getByRole("button", { name: "Référence" }), SOON)
      .toHaveAttribute("aria-pressed", "true");
    await copies.getByRole("button", { name: "Valeur fixe" }).click();
    await expect
      .element(copies.getByRole("combobox", { name: "copies : son type" }))
      .toHaveValue("number");
    expect(formats).toHaveLength(3);
  });

  it("gives an input of a function's step the control of its type once the index of the project is read (P15)", async () => {
    let read = () => {};
    const index = new Promise<void>((resolve) => {
      read = resolve;
    });
    worker.use(
      http.get("*/projects/:projectId/repository/index", async () => {
        await index;
        return indexOf([
          ...INDEXED,
          {
            kind: "function",
            path: "apps/api/src/billing/functions/invoices.function.ts",
            at: AT,
            declaredAs: "Invoices",
            slug: "invoices",
            steps: [
              {
                method: "send",
                at: AT,
                parameters: [
                  { name: "orderId", type: "string" },
                  { name: "priority", type: '"low" | "high"' },
                  { name: "paid", type: "boolean" },
                ],
              },
            ],
          },
        ]);
      }),
    );
    chargeOrder = CHARGE.replace(
      'import { Step } from "@repo/workflow";',
      'import { Step } from "@repo/workflow";\nimport { Invoices } from "#src/billing/functions/invoices.function";',
    )
      .replace(
        "  async run(",
        "  constructor(private readonly invoices: Invoices) {}\n\n  async run(",
      )
      .replace("await this.charge();", 'await this.invoices.send(input.order_id, "low");');
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^send Fonction/ }).click();
    const inputs = screen
      .getByRole("complementary", { name: "send · Fonction" })
      .getByRole("region", { name: "Entrées" });
    // By their place while the index is not read: a text, with no type.
    await expect.element(inputs.getByText(/^Par leur place/)).toBeVisible();
    await expect
      .element(
        inputs
          .getByRole("group", { name: "Entrée 2", exact: true })
          .getByRole("combobox", { name: "Entrée 2 : son type" }),
      )
      .toHaveValue("text");

    // Read, its type gives the same value its list, and one left out its own control.
    read();
    const priority = inputs
      .getByRole("group", { name: "priority", exact: true })
      .getByRole("combobox", { name: "priority", exact: true });
    await expect.element(priority, SOON).toHaveValue("low");
    const paid = inputs.getByRole("group", { name: "paid", exact: true });
    await expect
      .element(paid.getByRole("combobox", { name: "paid : son type" }))
      .toHaveValue("boolean");
    await paid.getByRole("button", { name: "Non" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('await this.invoices.send(input.order_id, "low", false);');
    await expect
      .poll(() => saves.at(-1), SOON)
      .toContain('this.invoices.send(input.order_id, "low", false)');
  });

  it("offers the headers a step may send, not those the engine sends", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const headers = screen
      .getByRole("complementary", { name: "label · Appel HTTP" })
      .getByRole("region", { name: "En-têtes" });
    await headers.getByRole("button", { name: "Ajouter un champ" }).click();
    const name = headers.getByRole("combobox", { name: "Nom du champ" });
    await expect.element(name).toHaveValue("Accept");
    await name.fill("t");
    await expect.element(screen.getByRole("option", { name: "Accept" })).toBeVisible();
    expect(screen.getByRole("option", { name: "Content-Type" }).query()).toBeNull();
    expect(screen.getByRole("option", { name: "Idempotency-Key" }).query()).toBeNull();
  });

  it("refuses a header the step sends already, written in other letters", async () => {
    shipOrder = TEXT.replace(
      'url: "https://carrier.example/labels" }',
      'url: "https://carrier.example/labels", headers: { Accept: "application/json" } }',
    );
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const headers = screen
      .getByRole("complementary", { name: "label · Appel HTTP" })
      .getByRole("region", { name: "En-têtes" });
    await expect.element(headers.getByRole("group", { name: "Accept", exact: true })).toBeVisible();
    await headers.getByRole("button", { name: "Ajouter un champ" }).click();
    const name = headers.getByRole("combobox", { name: "Nom du champ" });
    // The one it sends is not offered, in any letters.
    await expect.element(name).toHaveValue("Authorization");
    await name.fill("accept");
    const added = headers.getByRole("group", { name: "accept", exact: true });
    await added.getByRole("button", { name: "Valeur fixe" }).click();
    await added.getByRole("textbox").fill("text/plain");
    await userEvent.keyboard("{Enter}");
    await expect.element(headers.getByText("Ce champ existe déjà."), SOON).toBeVisible();
    expect(formatRequests).toBe(0);
  });

  it("writes a method picked after a key that moved nothing", async () => {
    shipOrder = TEXT.replace('method: "POST"', 'method: "OPTIONS"');
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    const method = drawer.getByRole("combobox", { name: "Méthode" });
    await method.click();
    await userEvent.keyboard("{Escape}");
    // The last method already: End moves nothing.
    await userEvent.keyboard("{End}");
    await expect.element(method).toHaveValue("OPTIONS");
    await method.selectOptions("GET");
    await expect.poll(() => formats.at(-1), SOON).toContain('method: "GET"');
    expect(formats).toHaveLength(1);
  });

  it("chooses a method with the keyboard, written when the list is left", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    const method = drawer.getByRole("combobox", { name: "Méthode" });
    await method.click();
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await expect.element(method).toHaveValue("PATCH");
    expect(formatRequests).toBe(0);
    await userEvent.keyboard("{Tab}");
    await expect.poll(() => formats.at(-1), SOON).toContain('method: "PATCH"');
    expect(formats).toHaveLength(1);
  });

  it("writes two methods chosen in a row in turn, the last one shown", async () => {
    const release = holdFormat();
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    const method = drawer.getByRole("combobox", { name: "Méthode" });
    await method.selectOptions("PUT");
    await expect.poll(() => formatRequests, SOON).toBe(1);
    await method.selectOptions("DELETE");
    await expect.element(method).toHaveValue("DELETE");
    release();
    await expect.poll(() => formats.at(-1), SOON).toContain('method: "DELETE"');
    expect(formats.map((text) => /method: "(\w+)"/.exec(text)?.[1])).toEqual(["PUT", "DELETE"]);
    await expect
      .element(screen.getByRole("button", { name: /^label Appel HTTP DELETE / }), SOON)
      .toBeVisible();
    await expect.element(method).toHaveValue("DELETE");
  });

  it("shows a method written outside the list as it is", async () => {
    shipOrder = TEXT.replace('method: "POST"', 'method: "post"');
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    await expect.element(drawer.getByRole("combobox", { name: "Méthode" })).toHaveValue("post");
  });
});

describe("the drawer of a database step (F-tiroirs-donnees)", () => {
  /** A workflow that reads an order, then marks it, in plain Drizzle as the generator writes it. */
  const STOCK = `import { Inject } from "@nestjs/common";
import { type Db, ordersTable } from "@repo/db";
import { Step, WorkflowError } from "@repo/workflow";
import { eq } from "drizzle-orm";

import { WORKFLOW_DB } from "#src/workflows/workflows.module";

@Workflow({
  slug: "charge-order",
  name: "Débiter une commande",
  version: 1,
  trigger: { type: "http" },
  route: { method: "POST", path: "/charge" },
})
export class ChargeOrderWorkflow {
  constructor(@Inject(WORKFLOW_DB) private readonly db: Db) {}

  async run(input: { order_id: string }) {
    const order = await this.order(input.order_id);
    await this.mark(order.id);
  }

  @Step()
  async order(orderId: string) {
    const [orderRow] = await this.db
      .select()
      .from(ordersTable)
      .where(eq(ordersTable.id, orderId))
      .limit(1);
    if (!orderRow) {
      throw new WorkflowError(404, "Unknown order");
    }
    return orderRow;
  }

  @Step({ transactional: true })
  async mark(orderId: string) {
    await this.db.update(ordersTable).set({ status: "paid" }).where(eq(ordersTable.id, orderId));
  }
}
`;
  /** The table of the orders, as the index of the branch knows it. */
  const ORDERS = {
    kind: "table",
    path: "packages/db/src/tables/orders.table.ts",
    at: AT,
    declaredAs: "ordersTable",
    name: "orders",
    columns: ["id", "status", "total_cents"].map((name) => ({ name, type: "text", at: AT })),
  };

  beforeEach(() => {
    chargeOrder = STOCK;
    worker.use(
      http.get("*/projects/:projectId/repository/index", () => indexOf([...INDEXED, ORDERS])),
    );
  });

  it("shows a read's table and conditions, and writes a condition added and taken off, with its operators", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    // Named as the index knows it, not by the name the file imports.
    await expect.element(drawer.getByText("orders", { exact: true })).toBeVisible();
    const where = drawer.getByRole("region", { name: "Où" });
    const id = where.getByRole("group", { name: "id =", exact: true });
    await expect.element(id.getByRole("combobox")).toHaveValue("orderId");

    // Given its column and its comparison first, among those of its table, then its value.
    await where.getByRole("button", { name: "Ajouter une condition" }).click();
    await where.getByRole("combobox", { name: "Colonne" }).last().selectOptions("total_cents");
    await where.getByRole("combobox", { name: "Comparaison" }).last().selectOptions("≥");
    expect(formatRequests).toBe(0);
    const total = where.getByRole("group", { name: "total_cents ≥", exact: true });
    await total.getByRole("button", { name: "Valeur fixe" }).click();
    await total.getByRole("combobox", { name: "total_cents ≥ : son type" }).selectOptions("number");
    await total.getByRole("textbox").fill("100");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".where(and(eq(ordersTable.id, orderId), gte(ordersTable.total_cents, 100)))");
    expect(formats.at(-1)).toContain('import { and, eq, gte } from "drizzle-orm";');
    await expect
      .element(where.getByRole("group", { name: "total_cents ≥", exact: true }), SOON)
      .toBeVisible();

    // `eq` stays imported: the update below still reads it.
    await where.getByRole("button", { name: "Retirer la condition sur id" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".where(gte(ordersTable.total_cents, 100))");
    expect(formats.at(-1)).toContain('import { eq, gte } from "drizzle-orm";');
    await expect
      .poll(() => saves.at(-1), SOON)
      .toContain(".where(gte(ordersTable.total_cents, 100))");
    expect(formats).toHaveLength(2);
  });

  it("offers the input of run in a step's query, and passes it to the step once picked (J13)", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Mettre à jour" });
    const id = drawer
      .getByRole("region", { name: "Où" })
      .getByRole("group", { name: "id =", exact: true });
    // The method of the step sees `orderId` alone; run has its input and the order read before.
    const field = id.getByRole("combobox");
    await field.fill("ord");
    await expect.element(screen.getByRole("option", { name: "order", exact: true })).toBeVisible();
    await field.fill("inp");
    await expect.element(screen.getByRole("option", { name: /^input/ })).toBeVisible();
    // Its fields come from the schema of its input, which this workflow has none of: typed.
    await field.fill("input.order_id");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".where(eq(ordersTable.id, input.order_id))");
    expect(formats.at(-1)).toContain("    await this.mark(order.id, input);\n");
    expect(formats.at(-1)).toContain(
      "  async mark(orderId: string, input: { order_id: string }) {\n",
    );
  });

  it("opens the names on a click, the fields of a route's input with their types, and none of the code's own (K13)", async () => {
    chargeOrder = STOCK.replace(
      "@Workflow({",
      `const LIMIT = 100;
const chargeInput = z.object({ id: z.uuid(), due: z.iso.date() });
type Input = z.output<typeof chargeInput>;

@Workflow({`,
    )
      .replace('path: "/charge" },\n', 'path: "/charge" },\n  input: chargeInput,\n')
      .replace('import { eq } from "drizzle-orm";', '$&\nimport { z } from "zod";')
      .replace("input: { order_id: string }", "input: Input");
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Mettre à jour" });
    const field = drawer
      .getByRole("region", { name: "Où" })
      .getByRole("group", { name: "id =", exact: true })
      .getByRole("combobox");
    // A value is there already: a click shows the others, not that one alone.
    await expect.element(field).toHaveValue("orderId");
    await field.click();
    const options = () =>
      screen
        .getByRole("listbox")
        .getByRole("option")
        .elements()
        .map((option) => [...option.children].map((part) => part.textContent).join(" "));
    await expect
      .poll(options)
      .toEqual([
        "orderId string",
        "input Input",
        "input.id uuid",
        "input.due date",
        "order",
        "LIMIT",
      ]);
    await screen.getByRole("option", { name: /^input\.id/ }).click();
    // The step did not take the input: it is passed with the value.
    await expect.poll(() => formats.at(-1), SOON).toContain(".where(eq(ordersTable.id, input.id))");
    expect(formats.at(-1)).toContain("async mark(orderId: string, input: Input)");
  });

  it("changes the table of a step for another of the project, and refuses one without its columns", async () => {
    const table = (name: string, columns: string[]) => ({
      ...ORDERS,
      path: `packages/db/src/tables/${name}.table.ts`,
      declaredAs: `${name}Table`,
      name,
      columns: columns.map((column) => ({ name: column, type: "text", at: AT })),
    });
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          ORDERS,
          table("products", ["id", "name", "stock"]),
          table("invoices", ["id", "status", "total_cents"]),
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Mettre à jour" });
    const choice = drawer.getByRole("combobox", { name: "Table" });
    await expect.element(choice).toHaveValue("orders");
    // The update writes `status`, which products does not have: nothing is written.
    await choice.selectOptions("products");
    await expect
      .element(
        drawer.getByText(
          "La table products n'a pas la colonne status : retirez-la d'abord de l'étape.",
        ),
        SOON,
      )
      .toBeVisible();
    expect(formats).toHaveLength(0);

    await choice.selectOptions("invoices");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        'await this.db.update(invoicesTable).set({ status: "paid" }).where(eq(invoicesTable.id, orderId));',
      );
    // The read still names orders: both are imported.
    expect(formats.at(-1)).toContain(
      'import { type Db, invoicesTable, ordersTable } from "@repo/db";',
    );
    expect(formats).toHaveLength(1);
    await expect.element(choice, SOON).toHaveValue("invoices");
  });

  // The arrows of the closed list changed only what it showed: the step kept its table until the
  // list was left (test of 2026-12-13, J17).
  it("writes a table reached with the arrows once they stop on it, the list still focused (J17)", async () => {
    const table = (name: string) => ({
      ...ORDERS,
      path: `packages/db/src/tables/${name}.table.ts`,
      declaredAs: `${name}Table`,
      name,
    });
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([...INDEXED, table("invoices"), ORDERS, table("payments")]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Mettre à jour" });
    const choice = drawer.getByRole("combobox", { name: "Table" });
    await choice.click();
    await userEvent.keyboard("{Escape}");
    // Up to invoices, then down past orders to payments: only where the arrows stop is written.
    await userEvent.keyboard("{ArrowUp}{ArrowDown}{ArrowDown}");
    await expect.element(choice).toHaveValue("payments");
    expect(formatRequests).toBe(0);
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        'await this.db.update(paymentsTable).set({ status: "paid" }).where(eq(paymentsTable.id, orderId));',
      );
    expect(formats).toHaveLength(1);
    await expect
      .element(screen.getByRole("button", { name: /^mark Mettre à jour payments/ }), SOON)
      .toBeVisible();
    await expect.element(choice).toHaveFocus();
    await expect.element(choice).toHaveValue("payments");

    // Left once written: nothing more is written.
    await userEvent.keyboard("{Tab}");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(formats).toHaveLength(1);
  });

  it("writes the columns of an update, and makes it fail when it changes no row", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Mettre à jour" });
    await expect
      .element(
        drawer.getByText("En transaction : ses écritures et ses émissions partent ensemble."),
      )
      .toBeVisible();
    // Its last condition stays: without it, the update would change every row of its table.
    const where = drawer.getByRole("region", { name: "Où" });
    await expect.element(where.getByRole("group", { name: "id =", exact: true })).toBeVisible();
    expect(where.getByRole("button", { name: "Retirer la condition sur id" }).query()).toBeNull();

    const values = drawer.getByRole("region", { name: "Valeurs" });
    await values
      .getByRole("group", { name: "status", exact: true })
      .getByRole("textbox")
      .fill("shipped");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain('.set({ status: "shipped" })');
    await values.getByRole("button", { name: "Ajouter une valeur" }).click();
    // Among the columns of its table that it does not write yet.
    const column = values.getByRole("combobox", { name: "Colonne" });
    await expect.element(column).toHaveValue("");
    await column.fill("t");
    expect(screen.getByRole("option", { name: "status" }).query()).toBeNull();
    await screen.getByRole("option", { name: "total_cents" }).click();
    const total = values.getByRole("group", { name: "total_cents", exact: true });
    await total.getByRole("button", { name: "Valeur fixe" }).click();
    await total.getByRole("combobox", { name: "total_cents : son type" }).selectOptions("number");
    await total.getByRole("textbox").fill("0");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('.set({ status: "shipped", total_cents: 0 })');

    // To fail, it names the rows it changed: the check reads them.
    const noRow = drawer.getByRole("group", { name: "Si aucune ligne n'est changée" });
    await noRow.getByRole("button", { name: "Échouer" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("    const rows = await this.db.update(ordersTable)");
    // With a message in French, which the client of the route reads: the engine's own is in
    // English (test of 2026-12-13, J20).
    expect(formats.at(-1)).toContain(
      '.where(eq(ordersTable.id, orderId)).returning();\n    if (rows.length === 0) {\n      throw new WorkflowError(409, "Aucune ligne de orders n\'a été changée.");\n    }',
    );
    await expect
      .element(drawer.getByRole("textbox", { name: "Message" }), SOON)
      .toHaveValue("Aucune ligne de orders n'a été changée.");
    await drawer.getByRole("textbox", { name: "Message" }).fill("Already shipped");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('throw new WorkflowError(409, "Already shipped");');

    await noRow.getByRole("button", { name: "Continuer", exact: true }).click();
    await expect.poll(() => formats.at(-1), SOON).not.toContain("rows.length");
    expect(formats.at(-1)).toContain("    await this.db.update(ordersTable)");
    expect(formats).toHaveLength(5);
  });

  // The column of a new value started on `id`, a name typed went after it (`idtotal`), its list
  // opened only with the down arrow, and the code took a column its table does not have (test of
  // 2026-12-13).
  it("starts a new value with no column, offers them on a click, and refuses one its table does not have", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Mettre à jour" });
    const values = drawer.getByRole("region", { name: "Valeurs" });
    await values.getByRole("button", { name: "Ajouter une valeur" }).click();
    const column = values.getByRole("combobox", { name: "Colonne" });
    await expect.element(column).toHaveFocus();
    await expect.element(column).toHaveValue("");
    expect(screen.getByRole("listbox").getByRole("option").elements()).toHaveLength(0);
    await column.click();
    await expect
      .poll(() =>
        screen
          .getByRole("listbox")
          .getByRole("option")
          .elements()
          .map((option) => option.textContent),
      )
      .toEqual(["id", "total_cents"]);

    await column.fill("totl");
    const value = values.getByRole("group", { name: "totl", exact: true });
    await value.getByRole("button", { name: "Valeur fixe" }).click();
    await value.getByRole("textbox").fill("12");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(values.getByText("La table orders n'a pas la colonne totl."))
      .toBeVisible();
    expect(formats).toHaveLength(0);
  });

  // An insert said the other columns took their default, of one not null with none too: only
  // TypeScript failed, in the Code view (test of 2026-12-13).
  it("says which columns an insert must give and has no value for, and offers them first", async () => {
    chargeOrder = STOCK.replace(
      'await this.db.update(ordersTable).set({ status: "paid" }).where(eq(ordersTable.id, orderId));',
      'await this.db.insert(ordersTable).values({ status: "paid" });',
    );
    const column = (name: string, more: object = {}) => ({ name, type: "text", at: AT, ...more });
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            columns: [
              column("id", { filled: true }),
              column("client", { required: true }),
              column("status", { filled: true }),
              column("note"),
              column("total_cents", { required: true }),
              column("created_at", { filled: true }),
            ],
          },
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Insérer une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Insérer une ligne" });
    const values = drawer.getByRole("region", { name: "Valeurs" });
    await expect
      .element(values)
      .toMatchTextContent(
        "Obligatoires, sans valeur : client, total_cents.Les autres colonnes prennent leur valeur par défaut, ou null.",
      );

    // Those it must give first, then the others; those the database fills apart, last.
    await values.getByRole("button", { name: "Ajouter une valeur" }).click();
    await values.getByRole("combobox", { name: "Colonne" }).click();
    await expect
      .poll(() =>
        screen
          .getByRole("listbox")
          .getByRole("option")
          .elements()
          .map((option) => option.textContent),
      )
      .toEqual(["clientobligatoire", "total_centsobligatoire", "note", "id", "created_at"]);
    await expect.element(screen.getByText("Remplies par la base")).toBeVisible();
    await screen.getByRole("option", { name: /^client/ }).click();
    const client = values.getByRole("group", { name: "client", exact: true });
    await client.getByRole("button", { name: "Valeur fixe" }).click();
    await client.getByRole("textbox").fill("Ada");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('.values({ status: "paid", client: "Ada" })');
    await expect
      .element(values, SOON)
      .toMatchTextContent("Obligatoire, sans valeur : total_cents.Les autres colonnes");
  });

  it("gives a value of a column its own control, as its table types it: a value of its list, yes or no, a Date, a number (P15)", async () => {
    const column = (name: string, type: string, more: object = {}) => ({
      name,
      type,
      at: AT,
      ...more,
    });
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            columns: [
              column("id", "uuid"),
              column("status", "text", { values: ["new", "paid", "shipped"] }),
              column("total_cents", "integer"),
              column("paid", "boolean"),
              column("shipped_at", "timestamp"),
            ],
          },
        ]),
      ),
    );
    const optionsOf = (choice: Locator) => () =>
      [...choice.element().querySelectorAll("option")].map((option) => option.text);
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Mettre à jour" });
    const values = drawer.getByRole("region", { name: "Valeurs" });

    // A value of the list shows in it, and another picked is written.
    const status = values
      .getByRole("group", { name: "status", exact: true })
      .getByRole("combobox", { name: "status", exact: true });
    await expect.element(status).toHaveValue("paid");
    await expect.poll(optionsOf(status)).toEqual(["new", "paid", "shipped"]);
    await status.selectOptions("shipped");
    await expect.poll(() => formats.at(-1), SOON).toContain('.set({ status: "shipped" })');

    // Added, a yes or no opens as one.
    const add = async (name: string) => {
      await values.getByRole("button", { name: "Ajouter une valeur" }).click();
      await values.getByRole("combobox", { name: "Colonne" }).fill(name);
      await screen.getByRole("option", { name, exact: true }).click();
      return values.getByRole("group", { name, exact: true });
    };
    const paid = await add("paid");
    await expect
      .element(paid.getByRole("combobox", { name: "paid : son type" }))
      .toHaveValue("boolean");
    await paid.getByRole("button", { name: "Oui" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('.set({ status: "shipped", paid: true })');

    // A timestamp is a Date: a moment typed in UTC, written new Date("…Z"), read back in its field.
    const shipped = await add("shipped_at");
    await expect
      .element(shipped.getByRole("combobox", { name: "shipped_at : son type" }))
      .toHaveValue("moment");
    const moment = shipped.getByRole("textbox", { name: "shipped_at", exact: true });
    await expect.element(moment).toHaveAttribute("type", "datetime-local");
    await moment.fill("2026-12-09T18:05");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('paid: true, shipped_at: new Date("2026-12-09T18:05:00Z") })');
    await expect
      .element(
        values
          .getByRole("group", { name: "shipped_at", exact: true })
          .getByRole("textbox", { name: "shipped_at", exact: true }),
        SOON,
      )
      .toHaveValue("2026-12-09T18:05");

    // A number has no control of its own: given fixed, it starts as one.
    const total = await add("total_cents");
    await total.getByRole("button", { name: "Valeur fixe" }).click();
    await expect
      .element(total.getByRole("combobox", { name: "total_cents : son type" }))
      .toHaveValue("number");
    expect(formats).toHaveLength(3);

    // A condition compares with a value of its column: the form follows the column chosen.
    const where = drawer.getByRole("region", { name: "Où" });
    await where.getByRole("button", { name: "Ajouter une condition" }).click();
    await where.getByRole("combobox", { name: "Colonne" }).last().selectOptions("status");
    const choice = where
      .getByRole("group", { name: "status =", exact: true })
      .getByRole("combobox", { name: "status =", exact: true });
    await expect.poll(optionsOf(choice)).toEqual(["Choisir une valeur", "new", "paid", "shipped"]);
    await where.getByRole("combobox", { name: "Colonne" }).last().selectOptions("paid");
    const yes = where.getByRole("group", { name: "paid =", exact: true });
    await expect
      .element(yes.getByRole("combobox", { name: "paid = : son type" }))
      .toHaveValue("boolean");
    await yes.getByRole("button", { name: "Non" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".where(and(eq(ordersTable.id, orderId), eq(ordersTable.paid, false)))");
    expect(formats).toHaveLength(4);

    // « contient » takes a pattern, not a value of the list: a text.
    await where.getByRole("button", { name: "Ajouter une condition" }).click();
    await where.getByRole("combobox", { name: "Colonne" }).last().selectOptions("status");
    await where.getByRole("combobox", { name: "Comparaison" }).last().selectOptions("contient");
    const pattern = where.getByRole("group", { name: "status contient", exact: true });
    await expect
      .element(pattern.getByRole("button", { name: "Référence" }))
      .toHaveAttribute("aria-pressed", "true");
    await pattern.getByRole("button", { name: "Valeur fixe" }).click();
    await expect
      .element(pattern.getByRole("combobox", { name: "status contient : son type" }))
      .toHaveValue("text");
  });

  it("puts conditions in a group, as parentheses, and changes how they hold: « et », « ou »", async () => {
    const screen = await open(CHARGE_ORDER);
    const card = screen.getByRole("button", { name: /^order Lire une ligne/ });
    await card.click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const where = drawer.getByRole("region", { name: "Où" });

    // A group starts with its first condition, the other way from those around it.
    await where.getByRole("button", { name: "Ajouter un groupe" }).click();
    await where.getByRole("combobox", { name: "Colonne" }).last().selectOptions("status");
    const status = where.getByRole("group", { name: "status =", exact: true });
    await status.getByRole("button", { name: "Valeur fixe" }).click();
    await status.getByRole("textbox").fill("paid");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('.where(and(eq(ordersTable.id, orderId), or(eq(ordersTable.status, "paid"))))');
    expect(formats.at(-1)).toContain('import { and, eq, or } from "drizzle-orm";');

    // Its next condition is added in it, and held to the first by « ou ».
    const group = where.getByRole("group", { name: "Groupe 1" });
    await group.getByRole("button", { name: "Ajouter une condition au groupe" }).click();
    await group.getByRole("combobox", { name: "Colonne" }).last().selectOptions("total_cents");
    await group.getByRole("combobox", { name: "Comparaison" }).last().selectOptions("<");
    const total = group.getByRole("group", { name: "total_cents <", exact: true });
    await total.getByRole("button", { name: "Valeur fixe" }).click();
    await total.getByRole("combobox", { name: "total_cents < : son type" }).selectOptions("number");
    await total.getByRole("textbox").fill("3");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('or(eq(ordersTable.status, "paid"), lt(ordersTable.total_cents, 3))))');
    const inGroup = group.getByRole("combobox", {
      name: "Lien entre les conditions 1 et 2 du groupe 1",
    });
    await expect.element(inGroup, SOON).toHaveValue("ou");

    // A link changes the whole of its level: the group's, then the conditions around it.
    await inGroup.selectOptions("et");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('and(eq(ordersTable.status, "paid"), lt(ordersTable.total_cents, 3))))');
    expect(formats.at(-1)).toContain('import { and, eq, lt } from "drizzle-orm";');
    const around = where.getByRole("combobox", {
      name: "Lien entre les conditions 1 et 2",
      exact: true,
    });
    await around.selectOptions("ou");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        '.where(or(eq(ordersTable.id, orderId), and(eq(ordersTable.status, "paid"), lt(ordersTable.total_cents, 3))))',
      );
    expect(formats.at(-1)).toContain('import { and, eq, lt, or } from "drizzle-orm";');
    // The card says it as it reads, with its parentheses.
    await expect
      .poll(() => card.element().textContent, SOON)
      .toMatch(/orders · où id = orderId ou \(status = "paid" et total_cents < 3\)$/);

    // The group goes with its last condition.
    await group.getByRole("button", { name: "Retirer la condition sur status" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".where(or(eq(ordersTable.id, orderId), and(lt(ordersTable.total_cents, 3))))");
    await group.getByRole("button", { name: "Retirer la condition sur total_cents" }).click();
    // The read's first condition is left alone, as the update's: the sixth write says it.
    await expect.poll(() => formats.length, SOON).toBe(6);
    expect(formats.at(-1)).not.toContain("total_cents");
    expect(formats.at(-1)).toContain('import { eq } from "drizzle-orm";');
    await expect
      .element(where.getByRole("group", { name: "Groupe 1" }), SOON)
      .not.toBeInTheDocument();
    expect(formats).toHaveLength(6);
  });

  it("compares with « est vide », « contient » and « est dans », the value kept across", async () => {
    const screen = await open(CHARGE_ORDER);
    const card = screen.getByRole("button", { name: /^order Lire une ligne/ });
    await card.click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const where = drawer.getByRole("region", { name: "Où" });

    // « Est vide » has no value to give: the condition is written as it is.
    await where.getByRole("button", { name: "Ajouter une condition" }).click();
    await where.getByRole("combobox", { name: "Colonne" }).last().selectOptions("status");
    await where.getByRole("combobox", { name: "Comparaison" }).last().selectOptions("est vide");
    expect(where.getByRole("group", { name: "status est vide", exact: true }).query()).toBeNull();
    await where.getByRole("button", { name: "Ajouter la condition" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".where(and(eq(ordersTable.id, orderId), isNull(ordersTable.status)))");
    expect(formats.at(-1)).toContain('import { and, eq, isNull } from "drizzle-orm";');

    // Given a comparison with a value, it waits for it: nothing is written before.
    const comparison = where.getByRole("combobox", { name: "Comparaison" }).last();
    await expect.element(comparison, SOON).toHaveValue("est vide");
    await comparison.selectOptions("contient");
    const contains = where.getByRole("group", { name: "status contient", exact: true });
    await expect.element(contains.getByText("Sans tenir compte des majuscules.")).toBeVisible();
    expect(formats).toHaveLength(1);
    await contains.getByRole("button", { name: "Valeur fixe" }).click();
    await contains.getByRole("textbox").fill("pa%d");
    await userEvent.keyboard("{Enter}");
    // Its `%` is a character like the others, not « any text ».
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        '.where(and(eq(ordersTable.id, orderId), ilike(ordersTable.status, "%pa\\\\%d%")))',
      );
    expect(formats.at(-1)).toContain('import { and, eq, ilike } from "drizzle-orm";');
    // Written once the code is read again with it: the next comparison starts from its value.
    await expect
      .poll(() => card.element().textContent, SOON)
      .toMatch(/orders · où id = orderId et status contient "pa%d"$/);

    // « Est dans » a list: the value goes in one, and out of it again.
    await comparison.selectOptions("est dans");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('inArray(ordersTable.status, ["pa%d"])');
    expect(formats.at(-1)).toContain('import { and, eq, inArray } from "drizzle-orm";');
    await expect
      .poll(() => card.element().textContent, SOON)
      .toMatch(/orders · où id = orderId et status est dans \["pa%d"\]$/);
    await comparison.selectOptions("=");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('.where(and(eq(ordersTable.id, orderId), eq(ordersTable.status, "pa%d")))');
    expect(formats.at(-1)).toContain('import { and, eq } from "drizzle-orm";');
    expect(formats).toHaveLength(4);
  });

  // Each change of a condition writes it whole: it starts from what is being written, not from what
  // the code said before, or it would undo it.
  it("keeps another comparison chosen while the first value of « est vide » is written", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const where = drawer.getByRole("region", { name: "Où" });
    const comparison = where.getByRole("combobox", { name: "Comparaison" }).last();
    await comparison.selectOptions("est vide");
    await expect.poll(() => formats.at(-1), SOON).toContain(".where(isNull(ordersTable.id))");
    const card = screen.getByRole("button", { name: /^order Lire une ligne/ });
    await expect.poll(() => card.element().textContent, SOON).toMatch(/où id est vide$/);
    await comparison.selectOptions("contient");
    const contains = where.getByRole("group", { name: "id contient", exact: true });
    await contains.getByRole("button", { name: "Valeur fixe" }).click();
    await contains.getByRole("textbox").fill("A1");

    const release = holdFormat();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formatRequests, SOON).toBe(2);
    await comparison.selectOptions("est dans");
    await expect.element(comparison).toHaveValue("est dans");
    release();

    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('.where(inArray(ordersTable.id, ["A1"]))');
    await expect.poll(() => card.element().textContent, SOON).toMatch(/où id est dans \["A1"\]$/);
    await expect.element(comparison).toHaveValue("est dans");
    expect(formats).toHaveLength(3);
  });

  it("keeps what is being written of a condition when the rest of it changes meanwhile", async () => {
    const screen = await open(CHARGE_ORDER);
    const card = screen.getByRole("button", { name: /^order Lire une ligne/ });
    await card.click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const where = drawer.getByRole("region", { name: "Où" });
    const comparison = where.getByRole("combobox", { name: "Comparaison" });
    const type = async (group: string, value: string) => {
      const field = where.getByRole("group", { name: group, exact: true });
      await field.getByRole("button", { name: "Valeur fixe" }).click();
      await field.getByRole("textbox").fill(value);
      await userEvent.keyboard("{Enter}");
    };
    /** Holds the write of `first`, and lets it go once the others are asked too. */
    const during = async (
      first: () => Promise<void>,
      others: (() => Promise<void>)[],
      shown: RegExp,
    ) => {
      const asked = formatRequests;
      const release = holdFormat();
      await first();
      await expect.poll(() => formatRequests, SOON).toBe(asked + 1);
      for (const other of others) await other();
      release();
      await expect.poll(() => card.element().textContent, SOON).toMatch(shown);
      expect(formats).toHaveLength(asked + 1 + others.length);
    };
    const column = where.getByRole("combobox", { name: "Colonne" });

    // A value, then another comparison.
    await during(() => type("id =", "A1"), [() => comparison.selectOptions("≠")], /où id ≠ "A1"$/);
    // A comparison, then another value.
    await during(() => comparison.selectOptions("="), [() => type("id ≠", "B2")], /où id = "B2"$/);
    // A column, then another comparison.
    await during(
      () => column.selectOptions("status"),
      [() => comparison.selectOptions("≠")],
      /où status ≠ "B2"$/,
    );
    // The three: the code is read again between two of them.
    await during(
      () => type("status ≠", "C3"),
      [() => comparison.selectOptions("contient"), () => column.selectOptions("id")],
      /où id contient "C3"$/,
    );

    // Taken off after all: the condition after it, which takes its place, is not changed for it.
    await where.getByRole("button", { name: "Ajouter une condition" }).click();
    await column.last().selectOptions("status");
    await comparison.last().selectOptions("est vide");
    await where.getByRole("button", { name: "Ajouter la condition" }).click();
    await expect
      .poll(() => card.element().textContent, SOON)
      .toMatch(/où id contient "C3" et status est vide$/);
    await during(
      () => type("id contient", "D4"),
      [
        () => comparison.first().selectOptions("="),
        () => where.getByRole("button", { name: "Retirer la condition sur id" }).click(),
      ],
      /où status est vide$/,
    );
  });

  it("gives « est dans » the values of its column to check, and a value per line for another (K14)", async () => {
    const column = (name: string, type: string, more: object = {}) => ({
      name,
      type,
      at: AT,
      ...more,
    });
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            columns: [
              column("id", "uuid"),
              column("status", "text", { values: ["new", "paid", "shipped"] }),
              column("client", "text"),
              column("total_cents", "integer"),
            ],
          },
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const where = drawer.getByRole("region", { name: "Où" });
    const add = async (name: string) => {
      await where.getByRole("button", { name: "Ajouter une condition" }).click();
      await where.getByRole("combobox", { name: "Colonne" }).last().selectOptions(name);
      await where.getByRole("combobox", { name: "Comparaison" }).last().selectOptions("est dans");
      return where.getByRole("group", { name: `${name} est dans`, exact: true });
    };
    const box = (group: Locator, name: string) =>
      group.getByRole("checkbox", { name, exact: true });

    // A new condition waits for all its values; none is said, and nothing is written.
    const status = await add("status");
    await status.getByRole("button", { name: "Valider" }).click();
    await expect.element(status.getByText("Cochez au moins une valeur.")).toBeVisible();
    await box(status, "shipped").click();
    await box(status, "new").click();
    expect(formats).toEqual([]);
    await status.getByRole("button", { name: "Valider" }).click();
    // In the order of the column, whatever the order they were checked in.
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('inArray(ordersTable.status, ["new", "shipped"])');

    // Read back, checked: another is written as it is checked, the next one meanwhile with it.
    await expect.element(box(status, "new"), SOON).toBeChecked();
    await expect.element(box(status, "paid")).not.toBeChecked();
    await box(status, "new").click();
    await box(status, "paid").click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('inArray(ordersTable.status, ["paid", "shipped"])');
    await expect.element(box(status, "new")).not.toBeChecked();
    await expect.element(box(status, "paid")).toBeChecked();

    // The last one off would find no row: it is said, and the code keeps its list.
    const written = formats.length;
    await box(status, "paid").click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('inArray(ordersTable.status, ["shipped"])');
    await box(status, "shipped").click();
    await expect.element(status.getByText("Cochez au moins une valeur.")).toBeVisible();
    expect(formats).toHaveLength(written + 1);
    await userEvent.keyboard("{Escape}");
    await expect.element(box(status, "shipped")).toBeChecked();

    // A text and a number have no list to check: one per line.
    const client = await add("client");
    await client.getByRole("button", { name: "Valeur fixe" }).click();
    await client.getByRole("textbox").fill('Ada\n\n Jean "JB" \n');
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('inArray(ordersTable.client, ["Ada", "Jean \\"JB\\""])');
    await expect.element(client.getByRole("textbox"), SOON).toHaveValue('Ada\nJean "JB"');

    const total = await add("total_cents");
    await total.getByRole("button", { name: "Valeur fixe" }).click();
    await total.getByRole("textbox").fill("100\ncent");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect.element(total.getByText(/^Un nombre s'écrit en chiffres/)).toBeVisible();
    await total.getByRole("textbox").fill("100\n2,5");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("inArray(ordersTable.total_cents, [100, 2.5])");
  });

  it("shows a step as its form or as its code, and writes the code of its method", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    const drawer = screen.getByRole("complementary", { name: "mark · Mettre à jour" });
    const views = drawer.getByRole("group", { name: "Vue de l'étape" });
    await expect
      .element(views.getByRole("button", { name: "Formulaire" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect.element(drawer.getByRole("region", { name: "Où" })).toBeVisible();
    // A switch between two views: the width of the panel, shared by its two options.
    const width = (element: Element) => element.getBoundingClientRect().width;
    const settings = drawer.getByRole("region", { name: "Réglages", exact: true }).element();
    expect(width(views.element())).toBeCloseTo(width(settings), 0);
    expect(width(views.getByRole("button", { name: "Formulaire" }).element())).toBeCloseTo(
      width(views.getByRole("button", { name: "Code" }).element()),
      0,
    );

    // Its code is that of its method, between its braces, in place of the form.
    await views.getByRole("button", { name: "Code" }).click();
    const field = drawer.getByRole("textbox", { name: "Code" });
    await expect
      .element(field)
      .toHaveValue(
        'await this.db.update(ordersTable).set({ status: "paid" }).where(eq(ordersTable.id, orderId));',
      );
    expect(drawer.getByRole("region", { name: "Où" }).query()).toBeNull();
    await field.fill(
      'await this.db.update(ordersTable).set({ status: "shipped" }).where(eq(ordersTable.id, orderId));',
    );
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        '  async mark(orderId: string) {\n    await this.db.update(ordersTable).set({ status: "shipped" }).where(eq(ordersTable.id, orderId));\n  }',
      );
    // Still a query the form reads: back on it, the value written is there.
    await views.getByRole("button", { name: "Formulaire" }).click();
    await expect
      .element(
        drawer
          .getByRole("region", { name: "Valeurs" })
          .getByRole("group", { name: "status", exact: true })
          .getByRole("textbox"),
        SOON,
      )
      .toHaveValue("shipped");

    // Code that is no query: the step is code, and its drawer keeps its code, with no form.
    await views.getByRole("button", { name: "Code" }).click();
    await field.fill("console.log(orderId);");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    const code = screen.getByRole("complementary", { name: "mark · Transaction" });
    await expect.element(code, SOON).toBeVisible();
    await expect
      .element(code.getByRole("textbox", { name: "Code" }))
      .toHaveValue("console.log(orderId);");
    expect(code.getByRole("group", { name: "Vue de l'étape" }).query()).toBeNull();
  });

  it("refuses an empty method, and says why", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    await drawer
      .getByRole("group", { name: "Vue de l'étape" })
      .getByRole("button", { name: "Code" })
      .click();
    const field = drawer.getByRole("textbox", { name: "Code" });
    await expect.element(field).toHaveValue(`const [orderRow] = await this.db
  .select()
  .from(ordersTable)
  .where(eq(ordersTable.id, orderId))
  .limit(1);
if (!orderRow) {
  throw new WorkflowError(404, "Unknown order");
}
return orderRow;`);
    await field.fill("  ");
    (field.element() as HTMLElement).blur();
    await expect
      .element(drawer.getByRole("alert"), SOON)
      .toHaveTextContent("Le code d'une étape ne peut pas être vide : supprimez-la.");
    expect(formats).toEqual([]);
  });

  it("keeps the fields of a read checked in its drawer, with the shape of its row, and all again (« Champs gardés »)", async () => {
    const types = { id: "uuid", status: "text", total_cents: "integer" };
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            columns: Object.entries(types).map(([name, type]) => ({ name, type, at: AT })),
          },
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const kept = drawer.getByRole("group", { name: "Champs gardés" });
    // All of them, as `select()` reads.
    for (const column of Object.keys(types)) {
      await expect
        .element(kept.getByRole("checkbox", { name: new RegExp(`^${column}`) }))
        .toBeChecked();
    }
    await expect
      .element(kept)
      .toHaveAccessibleDescription("Une ligne : { id: uuid, status: text, total_cents: integer }");
    await expect.element(kept.getByRole("button", { name: "Tout" })).toBeDisabled();

    await kept.getByRole("checkbox", { name: /^status/ }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".select({ id: ordersTable.id, total_cents: ordersTable.total_cents })");
    await expect
      .element(kept, SOON)
      .toHaveAccessibleDescription("Une ligne : { id: uuid, total_cents: integer }");
    await expect.element(kept.getByRole("checkbox", { name: /^status/ })).not.toBeChecked();

    await kept.getByRole("button", { name: "Tout" }).click();
    await expect.poll(() => formats.at(-1), SOON).toContain("      .select()\n");
    await expect.element(kept.getByRole("checkbox", { name: /^status/ }), SOON).toBeChecked();
    expect(formats).toHaveLength(2);
  });

  it("gives back the fields of a write checked in its drawer, in its returning (« Champs rendus »)", async () => {
    chargeOrder = STOCK.replace(
      'await this.db.update(ordersTable).set({ status: "paid" }).where(eq(ordersTable.id, orderId));',
      'const rows = await this.db.update(ordersTable).set({ status: "paid" }).where(eq(ordersTable.id, orderId)).returning();\n    return rows;',
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark / }).click();
    const drawer = screen.getByRole("complementary", { name: /^mark · / });
    const returned = drawer.getByRole("group", { name: "Champs rendus" });
    // All of them, as `returning()` gives back.
    for (const column of ["id", "status", "total_cents"]) {
      await expect
        .element(returned.getByRole("checkbox", { name: new RegExp(`^${column}`) }))
        .toBeChecked();
    }
    await returned.getByRole("checkbox", { name: /^total_cents/ }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toMatch(/\.returning\(\{\s*id: ordersTable\.id,\s*status: ordersTable\.status,?\s*\}\)/);
    await returned.getByRole("button", { name: "Tout" }).click();
    await expect.poll(() => formats.at(-1), SOON).toContain(".returning()");
    // A write that gives nothing back has no such boxes.
    expect(drawer.getByRole("group", { name: "Champs gardés" }).elements()).toHaveLength(0);
  });

  it("has no « Champs rendus » for a write that gives nothing back", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark / }).click();
    const drawer = screen.getByRole("complementary", { name: /^mark · / });
    await expect.element(drawer.getByText("orders", { exact: true })).toBeVisible();
    expect(drawer.getByRole("group", { name: "Champs rendus" }).elements()).toHaveLength(0);
  });

  it("unchecks every field with « Aucun », and writes nothing before one is checked", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^order Lire une ligne/ }).click();
    const drawer = screen.getByRole("complementary", { name: "order · Lire une ligne" });
    const kept = drawer.getByRole("group", { name: "Champs gardés" });
    await kept.getByRole("button", { name: "Aucun" }).click();
    for (const column of ["id", "status", "total_cents"]) {
      await expect
        .element(kept.getByRole("checkbox", { name: new RegExp(`^${column}`) }))
        .not.toBeChecked();
    }
    await expect
      .element(kept)
      .toHaveAccessibleDescription(
        "Aucun champ coché : cochez ceux à garder. La lecture ne change pas avant.",
      );
    expect(formatRequests).toBe(0);

    await kept.getByRole("checkbox", { name: /^status/ }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".select({ status: ordersTable.status })");
    await expect.element(kept, SOON).toHaveAccessibleDescription("Une ligne : { status: text }");
    await expect.element(kept.getByRole("checkbox", { name: /^id/ })).not.toBeChecked();
    // Checked again as the code keeps it: nothing to write, the boxes free at once.
    await kept.getByRole("button", { name: "Aucun" }).click();
    await kept.getByRole("checkbox", { name: /^status/ }).click();
    await expect.element(kept).toHaveAccessibleDescription("Une ligne : { status: text }");
    await expect.element(kept.getByRole("checkbox", { name: /^id/ })).toBeEnabled();
    expect(formats).toHaveLength(1);
  });

  it("adds a read of a table of the project from the menu, its drawer open on it (V3-ajouter-etape)", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    expect(
      menu.getByRole("group", { name: "Données" }).getByRole("option").elements().map(label),
    ).toEqual([
      "Lire une ligne",
      "Lire des lignes",
      "Compter des lignes",
      "Additionner une colonne",
      "Insérer une ligne",
      "Mettre à jour",
      "Supprimer des lignes",
    ]);
    await menu.getByRole("option", { name: "Lire une ligne", exact: true }).hover();
    const preview = menu.getByRole("region", { name: "Aperçu : Lire une ligne" });
    // The tables the index knows, by their name in the database.
    const table = preview.getByRole("combobox", { name: "Table" });
    await expect.element(table).toHaveValue("orders");
    expect(codeIn(preview)).toBe(
      "const row = await this.row();\n\n@Step()\nasync row() {\n  const [row] = await this.db.select().from(ordersTable).limit(1);\n  return row ?? null;\n}",
    );
    expect(preview.element().textContent).toContain("Nom donné row");
    await menu.getByRole("option", { name: "Lire une ligne", exact: true }).click();

    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("    await this.mark(order.id);\n    const row = await this.row();\n  }");
    expect(formats.at(-1)).toContain(
      "  @Step()\n  async row() {\n    const [row] = await this.db.select().from(ordersTable).limit(1);\n    return row ?? null;\n  }\n}",
    );
    // Its drawer, where its conditions are given: none yet, the first row comes.
    const drawer = screen.getByRole("complementary", { name: "row · Lire une ligne" });
    await expect.element(drawer, SOON).toBeVisible();
    await expect
      .element(
        drawer
          .getByRole("region", { name: "Où" })
          .getByRole("button", { name: "Ajouter une condition" }),
      )
      .toBeVisible();
  });

  // « heures » found nothing, though « Émettre » offered heures.saisies: one had to know to look
  // for « Émettre » (test of 2026-12-13, J25).
  it("finds an event or a table by its name, each part on it, and adds it (J25)", async () => {
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            path: "packages/db/src/tables/invoices.table.ts",
            declaredAs: "invoicesTable",
            name: "invoices",
          },
          ORDERS,
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    const field = menu.getByRole("combobox", { name: "Filtrer les éléments" });
    const offered = () => menu.getByRole("option").elements().map(label);

    // By a part of its name: what sends it. Charge-order is an HTTP workflow, which runs in the
    // request: it waits for no event, so « Attendre order.shipped » is not offered here.
    await field.fill("shipped");
    expect(offered()).toEqual(["Émettre order.shipped"]);
    const emit = menu.getByRole("region", { name: "Aperçu : Émettre order.shipped" });
    expect(codeIn(emit)).toBe("await emit(orderShippedEvent, {});");
    // The event is in its name: no list to choose another.
    expect(emit.getByRole("combobox", { name: "Événement" }).query()).toBeNull();
    // By the words of a kind and a name: those of that kind only.
    await field.fill("emettre order");
    expect(offered()).toEqual(["Émettre order.paid", "Émettre order.shipped"]);
    // The words of a kind alone: the kind, its event chosen in its preview.
    await field.fill("emettre");
    expect(offered()).toContain("Émettre");
    expect(offered()).not.toContain("Émettre order.paid");

    // A table: each step on it, but a total, which has no number column to add up there.
    await field.fill("invoices");
    expect(offered()).toEqual([
      "Lire une ligne de invoices",
      "Lire des lignes de invoices",
      "Compter des lignes de invoices",
      "Insérer une ligne dans invoices",
      "Mettre à jour invoices",
      "Supprimer des lignes de invoices",
    ]);
    const read = menu.getByRole("region", { name: "Aperçu : Lire une ligne de invoices" });
    expect(read.getByRole("combobox", { name: "Table" }).query()).toBeNull();
    expect(codeIn(read)).toContain(".from(invoicesTable).limit(1);");
    await userEvent.keyboard("{Enter}");

    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("const [row] = await this.db.select().from(invoicesTable).limit(1);");
    expect(formats).toHaveLength(1);
  });

  it("adds an update that changes nothing yet, and says it would change every row with no condition", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    await menu.getByRole("option", { name: "Mettre à jour", exact: true }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("  async updateRows() {\n    await this.db.update(ordersTable).set({});\n  }");
    const drawer = screen.getByRole("complementary", { name: "updateRows · Mettre à jour" });
    await expect
      .element(
        drawer.getByText(
          "Sans condition, elle change toutes les lignes de sa table : ajoutez-en une.",
        ),
        SOON,
      )
      .toBeVisible();
  });

  it("adds a read of rows from the menu, a hundred at most, and changes how many (J16)", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    await menu.getByRole("option", { name: "Lire des lignes", exact: true }).click();
    // Kept under the step's name, for the steps after it: a list to go through.
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("    await this.mark(order.id);\n    const rows = await this.rows();\n  }");
    expect(formats.at(-1)).toContain(
      "  @Step()\n  async rows() {\n    const rows = await this.db.select().from(ordersTable).limit(100);\n    return rows;\n  }\n}",
    );
    const drawer = screen.getByRole("complementary", { name: "rows · Lire des lignes" });
    await expect.element(drawer, SOON).toBeVisible();
    await expect
      .element(drawer.getByRole("group", { name: "Champs gardés" }))
      .toHaveAccessibleDescription("Chaque ligne : { id: text, status: text, total_cents: text }");
    await expect
      .element(
        drawer
          .getByRole("group", { name: "Si aucune ligne ne correspond" })
          .getByRole("button", { name: "Continuer avec une liste vide" }),
      )
      .toHaveAttribute("aria-pressed", "true");

    const most = drawer.getByRole("textbox", { name: "Lignes au plus" });
    await expect.element(most).toHaveValue("100");
    await most.fill("20");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain(".from(ordersTable).limit(20);");
    // Empty: all of them.
    await most.fill("");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("    const rows = await this.db.select().from(ordersTable);\n    return rows;");
    await expect
      .element(drawer.getByRole("textbox", { name: "Lignes au plus" }), SOON)
      .toHaveAttribute("placeholder", "Toutes");
  });

  it("adds a delete that deletes no row before its condition is changed, and keeps one (J16)", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    await menu.getByRole("option", { name: "Supprimer des lignes", exact: true }).hover();
    expect(
      menu.getByRole("region", { name: "Aperçu : Supprimer des lignes" }).element().textContent,
    ).toContain("elle ne supprime rien avant que vous la changiez");
    await menu.getByRole("option", { name: "Supprimer des lignes", exact: true }).click();
    // In the transaction of its step, its condition on the key of the table holding no row.
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        "  @Step({ transactional: true })\n  async deleteRows() {\n    await this.db.delete(ordersTable).where(inArray(ordersTable.id, []));\n  }",
      );
    expect(formats.at(-1)).toMatch(/import \{[^}]*\binArray\b[^}]*\} from "drizzle-orm";/);
    const drawer = screen.getByRole("complementary", { name: "deleteRows · Supprimer des lignes" });
    await expect
      .element(
        drawer.getByText(
          "Elle ne supprime encore aucune ligne : aucune n'a id dans une liste vide. Changez cette condition.",
        ),
        SOON,
      )
      .toBeVisible();
    // Its only condition stays: without it, it would delete every row of its table.
    const where = drawer.getByRole("region", { name: "Où" });
    expect(where.getByRole("button", { name: "Retirer la condition sur id" }).query()).toBeNull();
    await expect
      .element(
        drawer
          .getByRole("group", { name: "Si aucune ligne n'est supprimée" })
          .getByRole("button", { name: "Continuer" }),
      )
      .toHaveAttribute("aria-pressed", "true");
  });

  it("adds a count of rows from the menu, kept as a number, and counts those of a condition (J16)", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    await menu.getByRole("option", { name: "Compter des lignes", exact: true }).hover();
    expect(
      menu.getByRole("region", { name: "Aperçu : Compter des lignes" }).element().textContent,
    ).toContain("0 quand aucune ne les remplit");
    await menu.getByRole("option", { name: "Compter des lignes", exact: true }).click();
    // Kept under the step's name, for the steps after it: a number, 0 with no row.
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        "    await this.mark(order.id);\n    const rowCount = await this.rowCount();\n  }",
      );
    expect(formats.at(-1)).toContain(
      "  @Step()\n  async rowCount() {\n    const [row] = await this.db.select({ count: count() }).from(ordersTable);\n    return row?.count ?? 0;\n  }\n}",
    );
    expect(formats.at(-1)).toMatch(/import \{[^}]*\bcount\b[^}]*\} from "drizzle-orm";/);
    const drawer = screen.getByRole("complementary", { name: "rowCount · Compter des lignes" });
    await expect
      .element(
        drawer.getByText("Elle rend leur nombre : 0 quand aucune ligne ne remplit ses conditions."),
        SOON,
      )
      .toBeVisible();
    // A number always comes back: no failure for want of a row, no columns kept.
    expect(drawer.getByRole("group", { name: /^Si aucune ligne/ }).query()).toBeNull();
    expect(drawer.getByRole("group", { name: "Champs gardés" }).query()).toBeNull();

    const where = drawer.getByRole("region", { name: "Où" });
    await expect
      .element(
        where.getByText("Les lignes comptées remplissent ces conditions ; sans condition, toutes."),
      )
      .toBeVisible();
    await where.getByRole("button", { name: "Ajouter une condition" }).click();
    await where.getByRole("combobox", { name: "Colonne" }).last().selectOptions("status");
    const status = where.getByRole("group", { name: "status =", exact: true });
    await status.getByRole("button", { name: "Valeur fixe" }).click();
    await status.getByRole("textbox").fill("paid");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        'const [row] = await this.db.select({ count: count() }).from(ordersTable).where(eq(ordersTable.status, "paid"));',
      );
  });

  it("adds a total of a column of numbers from the menu, and changes the column it adds up (J16)", async () => {
    const column = (name: string, type = "text") => ({ name, type, at: AT });
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            ...ORDERS,
            columns: [
              column("id", "uuid"),
              column("status"),
              column("total_cents", "integer"),
              column("tip", "numeric"),
            ],
          },
          // First by its name, and no column of numbers: a total is not offered on it.
          {
            ...ORDERS,
            path: "packages/db/src/tables/clients.table.ts",
            declaredAs: "clientsTable",
            name: "clients",
            columns: [column("id", "uuid"), column("name")],
          },
        ]),
      ),
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    await menu.getByRole("option", { name: "Lire une ligne", exact: true }).hover();
    await expect.element(menu.getByRole("combobox", { name: "Table" })).toHaveValue("clients");
    await menu.getByRole("option", { name: "Additionner une colonne", exact: true }).hover();
    const preview = menu.getByRole("region", { name: "Aperçu : Additionner une colonne" });
    const table = preview.getByRole("combobox", { name: "Table" });
    await expect.element(table).toHaveValue("orders");
    expect(
      table
        .getByRole("option")
        .elements()
        .map((option) => option.textContent),
    ).toEqual(["orders"]);
    await menu.getByRole("option", { name: "Additionner une colonne", exact: true }).click();
    // Its first column of numbers, as a number, 0 with no row: as the formatter writes it.
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("    await this.mark(order.id);\n    const total = await this.total();\n  }");
    expect(formats.at(-1)).toContain(
      "  @Step()\n  async total() {\n    const [row] = await this.db\n      .select({ total: sum(ordersTable.total_cents).mapWith(Number) })\n      .from(ordersTable);\n    return row?.total ?? 0;\n  }\n}",
    );
    expect(formats.at(-1)).toMatch(/import \{[^}]*\bsum\b[^}]*\} from "drizzle-orm";/);
    const drawer = screen.getByRole("complementary", { name: "total · Additionner une colonne" });
    await expect
      .element(
        drawer.getByText(
          "Elle rend le total de la colonne : 0 quand aucune ligne ne remplit ses conditions.",
        ),
        SOON,
      )
      .toBeVisible();
    expect(drawer.getByRole("group", { name: /^Si aucune ligne/ }).query()).toBeNull();

    // The columns of numbers of its table, an integer or a decimal.
    const summed = drawer.getByRole("combobox", { name: "Colonne additionnée" });
    await expect.element(summed).toHaveValue("total_cents");
    expect(
      summed
        .getByRole("option")
        .elements()
        .map((option) => option.textContent),
    ).toEqual(["total_cents", "tip"]);
    await summed.selectOptions("tip");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(".select({ total: sum(ordersTable.tip).mapWith(Number) })");
  });

  it("keeps the rows in the menu when the project has no table, and offers to create one", async () => {
    worker.use(http.get("*/projects/:projectId/repository/index", () => indexOf(INDEXED)));
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("button", { name: /^mark Mettre à jour/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const menu = screen.getByRole("dialog", { name: "Ajouter après mark" });
    // The owner's ask of 2026-12-09: the rows stay, and create the table they need.
    const rows = menu.getByRole("group", { name: "Données" });
    await expect.element(rows).toBeVisible();
    expect(rows.getByRole("option").elements().map(label)).toEqual([
      "Lire une ligne",
      "Lire des lignes",
      "Compter des lignes",
      "Additionner une colonne",
      "Insérer une ligne",
      "Mettre à jour",
      "Supprimer des lignes",
    ]);
    await menu.getByRole("combobox", { name: "Filtrer les éléments" }).fill("Mettre à jour");
    await expect
      .element(
        menu
          .getByRole("region", { name: "Aperçu : Mettre à jour" })
          .getByRole("button", { name: "Nouvelle table…" }),
      )
      .toBeVisible();
    expect(menu.getByText(/^Pas ici/).query()).toBeNull();
  });
});

describe("the settings and the documentation of a workflow (V2-workflow-reglages)", () => {
  it("starts it with another event of its application: the trigger, its input and its import follow", async () => {
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    // It says the form its file follows.
    await expect
      .element(screen.getByText(/s'écrivent dans @Workflow\(…\), la forme que suit pay-order/))
      .toBeVisible();
    const event = screen.getByRole("combobox", { name: "Événement" });
    await expect.element(event).toHaveValue("order.paid");
    // Its input is the event's: read only here, its fields in a table.
    const fields = screen.getByRole("table", { name: "Champs de l'entrée" });
    const names = () =>
      [...fields.element().querySelectorAll("tbody tr")].map((row) => row.textContent);
    await expect.poll(names, SOON).toEqual(["order_id", "amount"]);

    await event.selectOptions("order.shipped");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('trigger: { type: "event", event: orderShippedEvent.name },');
    expect(formats.at(-1)).toContain("input: orderShippedEvent.schema,");
    expect(formats.at(-1)).toContain("type Input = z.output<typeof orderShippedEvent.schema>;");
    expect(formats.at(-1)).toContain(
      'import { orderShippedEvent } from "#src/orders/events/order-shipped.event";',
    );
    expect(formats.at(-1)).not.toContain("orderPaidEvent");
    // The editor takes it, the draft is saved, and the tab reads the code again: the fields of
    // the input are those of the new event, which no choice shown at once would give.
    await expect.poll(code, SOON).toContain("event: orderShippedEvent.name");
    await expect.poll(() => saves.at(-1), SOON).toContain("orderShippedEvent.schema");
    await expect.poll(names, SOON).toEqual(["order_id"]);
    await expect.element(event).toHaveValue("order.shipped");
  });

  it("shows each field of its own input: its type, whether a list or left out, its constraints (G3)", async () => {
    chargeOrder = CHARGE.replace(
      'import { Step } from "@repo/workflow";',
      `import { Step } from "@repo/workflow";
import { z } from "zod";

const chargeInput = z
  .object({
    order_id: z.uuid(),
    amount_cents: z.int().positive().max(500),
    note: z.string().min(3).max(80).optional(),
    lines: z
      .array(z.object({ sku: z.string().regex(/^[A-Z]{3}$/), quantity: z.int().min(1) }))
      .min(2),
    priority: z.enum(["low", "high", "urgent"]),
    day: z.iso.date().refine(isWorkday),
    meta: z.record(z.string(), z.string()),
  })
  .refine((input) => input.lines.length < 100);`,
    ).replace(
      'route: { method: "POST", path: "/charge" },',
      'route: { method: "POST", path: "/charge" },\n  input: chargeInput,',
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const fields = screen.getByRole("table", { name: "Champs de l'entrée" });
    // Each row as its cells read, its field's controls as they stand: the constraints one by one.
    const rows = () =>
      [...fields.element().querySelectorAll("tbody tr")].map((row) =>
        [...row.querySelectorAll("th, td")]
          .slice(0, 5)
          .map((cell, index) =>
            index === 4
              ? [...cell.querySelectorAll("li")].map((chip) => chip.textContent)
              : cellText(cell),
          ),
      );
    await expect
      .poll(
        () => [...fields.element().querySelectorAll("thead th")].map((th) => th.textContent),
        SOON,
      )
      .toEqual([
        "Champ",
        "Type",
        "Tableau",
        "Facultatif",
        "Contraintes",
        "Documentation",
        "Retirer",
      ]);
    expect(rows()).toEqual([
      // An uuid and an integer said by their type, as a column says them (J15).
      ["order_id", "uuid", "non", "non", []],
      ["amount_cents", "entier", "non", "non", ["> 0", "≤ 500"]],
      ["note", "texte", "non", "oui", ["3–80 car."]],
      ["lines", "objet", "oui", "non", ["2 éléments min."]],
      // The fields of its objects, under its path.
      ["lines[].sku", "texte", "non", "non", ["motif"]],
      ["lines[].quantity", "entier", "non", "non", ["≥ 1"]],
      ["priority", "liste · 3 valeurs", "non", "non", []],
      // A day is a date to the table, as its menu writes one (J14).
      ["day", "date", "non", "non", ["code : isWorkday"]],
      // What the reader does not read: its zod says what it is.
      ["meta", "z.record(z.string(), z.string())", "non", "non", []],
    ]);
    // A chip that names code shows it on hover.
    await expect.element(fields.getByText("motif")).toHaveAttribute("title", "/^[A-Z]{3}$/");
    await expect
      .element(fields.getByText("code : isWorkday"))
      .toHaveAttribute("title", ".refine(isWorkday)");
    // A rule on all of them, under the table: its check, which changes there.
    const whole = screen.getByRole("group", { name: "Contraintes sur l'ensemble · 1" });
    await expect
      .element(whole.getByRole("textbox", { name: "Vérification" }))
      .toHaveValue("(input) => input.lines.length < 100");
    // Its fields are added in the table too; nothing is written by reading them.
    await expect
      .element(
        screen
          .getByRole("region", { name: "Entrée" })
          .getByRole("button", { name: "Ajouter un champ" }),
      )
      .toBeVisible();
    expect(formatRequests).toBe(0);
  });

  /** The charge with an input of its own whose schema holds `shape`, at its Réglages tab. */
  const chargeWith = async (shape: string) => {
    chargeOrder = CHARGE.replace(
      'import { Step } from "@repo/workflow";',
      `import { Step } from "@repo/workflow";
import { z } from "zod";

const chargeInput = z.object({
${shape}
});`,
    ).replace(
      'route: { method: "POST", path: "/charge" },',
      'route: { method: "POST", path: "/charge" },\n  input: chargeInput,',
    );
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    return { screen, fields: screen.getByRole("table", { name: "Champs de l'entrée" }) };
  };

  it("writes the constraints of a number of its own input from its popover, a message kept (G3)", async () => {
    const { screen, fields } = await chargeWith(
      '  amount_cents: z.int().positive().max(500, "Trop cher"),',
    );
    await fields.getByRole("button", { name: "Contraintes de amount_cents" }).click();
    const popover = screen.getByRole("dialog", { name: "Contraintes · amount_cents" });
    // As the code says it: a strict bound reads as its value, and says it.
    await expect.element(popover.getByRole("textbox", { name: "Minimum" })).toHaveValue("0");
    await expect.element(popover.getByText("Exclu (>)")).toBeVisible();
    await expect.element(popover.getByRole("checkbox", { name: "Entier" })).toBeChecked();
    await expect
      .element(popover.getByText('Dans le code : z.int().positive().max(500, "Trop cher")'))
      .toBeVisible();

    // A bound changed: its value only, its message stays; the popover reads the code again.
    await popover.getByRole("textbox", { name: "Maximum" }).fill("600");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('amount_cents: z.int().positive().max(600, "Trop cher"),');
    await expect
      .element(popover.getByText('Dans le code : z.int().positive().max(600, "Trop cher")'), SOON)
      .toBeVisible();
    await expect.element(fields.getByText("≤ 600")).toBeVisible();

    // A step added, then no longer whole: a number, in zod 4's words.
    await popover.getByRole("textbox", { name: "Multiple de" }).fill("5");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('amount_cents: z.int().positive().max(600, "Trop cher").multipleOf(5),');
    await expect.element(fields.getByText("multiple de 5"), SOON).toBeVisible();
    await popover.getByRole("checkbox", { name: "Entier" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('amount_cents: z.number().positive().max(600, "Trop cher").multipleOf(5),');
    await expect.element(popover.getByRole("checkbox", { name: "Entier" }), SOON).not.toBeChecked();
    // As typing does: saved as a draft a moment later.
    await expect.poll(() => saves.at(-1), SOON).toContain("z.number().positive()");
  });

  // Typed one after the other, the second bound left with the field as it was before the first
  // was written, and was refused: « Ce champ n'est plus dans le code » (test of 2026-12-13, J24).
  it("writes two bounds typed one after the other, the second over the first (J24)", async () => {
    const { screen, fields } = await chargeWith("  hours: z.number(),");
    await fields.getByRole("button", { name: "Contraintes de hours" }).click();
    const popover = screen.getByRole("dialog", { name: "Contraintes · hours" });
    // The first still on its way when the second is typed.
    const release = holdFormat();
    await popover.getByRole("textbox", { name: "Minimum" }).fill("0,25");
    await popover.getByRole("textbox", { name: "Maximum" }).click();
    await expect.poll(() => formatRequests, SOON).toBe(1);
    await popover.getByRole("textbox", { name: "Maximum" }).fill("12");
    await userEvent.keyboard("{Tab}");
    release();
    await expect.poll(() => formats.at(-1), SOON).toContain("hours: z.number().min(0.25).max(12),");
    expect(formats).toHaveLength(2);
    await expect
      .element(popover.getByText("Dans le code : z.number().min(0.25).max(12)"), SOON)
      .toBeVisible();
    expect(
      popover.getByText("Ce champ n'est plus dans le code : il a changé depuis.").query(),
    ).toBeNull();
  });

  it("writes the length, the format and the pattern of a text, and the elements of a list (G3)", async () => {
    const { screen, fields } = await chargeWith(`  note: z.string().optional(),
  tags: z.array(z.string()).min(1),`);
    await fields.getByRole("button", { name: "Contraintes de note" }).click();
    const note = screen.getByRole("dialog", { name: "Contraintes · note" });
    await note.getByRole("textbox", { name: "Longueur max." }).fill("80");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain("note: z.string().max(80).optional(),");
    await note.getByRole("combobox", { name: "Format" }).selectOptions("Email");
    await expect.poll(() => formats.at(-1), SOON).toContain("note: z.email().max(80).optional(),");
    // Typed without its slashes, the pattern gets them.
    await note.getByRole("textbox", { name: "Motif" }).fill("^[a-z.@]+$");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("note: z.email().max(80).regex(/^[a-z.@]+$/).optional(),");
    await expect
      .element(fields.getByRole("row", { name: /^note/ }).getByText("motif"), SOON)
      .toBeVisible();
    await userEvent.keyboard("{Escape}");

    await fields.getByRole("button", { name: "Contraintes de tags" }).click();
    const tags = screen.getByRole("dialog", { name: "Contraintes · tags" });
    await expect.element(tags.getByRole("textbox", { name: "Éléments min." })).toHaveValue("1");
    await tags.getByRole("textbox", { name: "Éléments max." }).fill("5");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("tags: z.array(z.string()).min(1).max(5),");
    await expect.element(fields.getByText("1–5 éléments"), SOON).toBeVisible();
  });

  it("adds and takes away the values of a list of values (G3)", async () => {
    const { screen, fields } = await chargeWith('  priority: z.enum(["low", "high"]),');
    await fields.getByRole("button", { name: "Contraintes de priority" }).click();
    const popover = screen.getByRole("dialog", { name: "Contraintes · priority" });
    await popover.getByRole("textbox", { name: "Ajouter une valeur" }).fill("urgent");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('priority: z.enum(["low", "high", "urgent"]),');
    // The type of the field says its count, as the option its list has chosen.
    await expect
      .poll(
        () =>
          (
            fields
              .getByRole("combobox", { name: "Type de priority" })
              .element() as HTMLSelectElement
          ).selectedOptions[0]?.textContent,
        SOON,
      )
      .toBe("liste · 3 valeurs");
    await popover.getByRole("button", { name: "Retirer low" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('priority: z.enum(["high", "urgent"]),');
    // A value the list has already is said, and nothing is written.
    const written = formats.length;
    await popover.getByRole("textbox", { name: "Ajouter une valeur" }).fill("high");
    await userEvent.keyboard("{Enter}");
    await expect.element(popover.getByText("Chaque valeur de la liste est unique.")).toBeVisible();
    expect(formats).toHaveLength(written);
  });

  it("writes « Sans doublon » on a list of texts and takes it off, and on no list of objects (G3)", async () => {
    const { screen, fields } = await chargeWith(`  tags: z.array(z.string()).min(1),
  lines: z.array(z.object({ sku: z.string() })),`);
    await fields.getByRole("button", { name: "Contraintes de tags" }).click();
    const tags = screen.getByRole("dialog", { name: "Contraintes · tags" });
    await tags.getByRole("checkbox", { name: "Sans doublon" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        'tags: z.array(z.string()).min(1).refine((items) => new Set(items).size === items.length, "Expected no duplicates"),',
      );
    await expect
      .element(fields.getByRole("row", { name: /^tags/ }).getByText("sans doublon"), SOON)
      .toBeVisible();
    await expect.element(tags.getByRole("checkbox", { name: "Sans doublon" })).toBeChecked();
    await tags.getByRole("checkbox", { name: "Sans doublon" }).click();
    await expect.poll(() => formats.at(-1), SOON).toContain("tags: z.array(z.string()).min(1),");
    await expect
      .element(fields.getByRole("row", { name: /^tags/ }).getByText("sans doublon"), SOON)
      .not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    // Two objects are two to `new Set`, whatever they hold: the list has its bounds only.
    await fields.getByRole("button", { name: "Contraintes de lines" }).click();
    const lines = screen.getByRole("dialog", { name: "Contraintes · lines" });
    await expect.element(lines.getByRole("textbox", { name: "Éléments min." })).toBeVisible();
    await expect
      .element(lines.getByRole("checkbox", { name: "Sans doublon" }))
      .not.toBeInTheDocument();
  });

  it("bounds a date after and before a day or a moment, and says a date it cannot write (G3)", async () => {
    const { screen, fields } = await chargeWith("  ship_on: z.date(),");
    await fields.getByRole("button", { name: "Contraintes de ship_on" }).click();
    const popover = screen.getByRole("dialog", { name: "Contraintes · ship_on" });
    await popover.getByRole("textbox", { name: "Après" }).fill("2026-01-01");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('ship_on: z.date().min(new Date("2026-01-01")),');
    await expect.element(fields.getByText("≥ 2026-01-01"), SOON).toBeVisible();

    // Said in the popover, and nothing written.
    const written = formats.length;
    await popover.getByRole("textbox", { name: "Avant" }).fill("2025-12-31");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(popover.getByText("La date « Après » dépasse la date « Avant »."), SOON)
      .toBeVisible();
    await popover.getByRole("textbox", { name: "Avant" }).fill("31/12/2026");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(popover.getByText("Une date s'écrit 2026-01-31, ou 2026-01-31T09:00:00Z."), SOON)
      .toBeVisible();
    expect(formats).toHaveLength(written);

    await popover.getByRole("textbox", { name: "Avant" }).fill("2026-12-31T18:00:00Z");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain(
        'ship_on: z.date().min(new Date("2026-01-01")).max(new Date("2026-12-31T18:00:00Z")),',
      );
    await expect.element(fields.getByText("≤ 2026-12-31T18:00:00Z"), SOON).toBeVisible();
  });

  it("says why a constraint cannot be written, and writes nothing (G3)", async () => {
    const { screen, fields } = await chargeWith(`  amount_cents: z.int().min(1).max(500),
  gift: z.boolean(),
  meta: z.record(z.string(), z.string()),`);
    await fields.getByRole("button", { name: "Contraintes de amount_cents" }).click();
    const popover = screen.getByRole("dialog", { name: "Contraintes · amount_cents" });
    await popover.getByRole("textbox", { name: "Minimum" }).fill("900");
    await userEvent.keyboard("{Enter}");
    await expect.element(popover.getByText("Le minimum dépasse le maximum.")).toBeVisible();
    await popover.getByRole("textbox", { name: "Maximum" }).fill("cent");
    await userEvent.keyboard("{Enter}");
    await expect.element(popover.getByText("Une contrainte se donne par un nombre.")).toBeVisible();
    expect(formatRequests).toBe(0);
    // A field the reader does not read has no button; a boolean has one, for its rules in code.
    expect(
      fields
        .getByRole("button", { name: /^Contraintes de/ })
        .elements()
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Contraintes de amount_cents", "Contraintes de gift"]);
  });

  it("changes the check and the message of a rule in code in its place, and takes it off (G3)", async () => {
    const { screen, fields } =
      await chargeWith(`  day: z.iso.date().refine(isWorkday, "Un jour ouvré"),
  name: z.string().trim(),`);
    await fields.getByRole("button", { name: "Contraintes de day" }).click();
    const popover = screen.getByRole("dialog", { name: "Contraintes · day" });
    const rule = popover.getByRole("group", { name: "Contrainte 1 · isWorkday" });
    const check = rule.getByRole("textbox", { name: "Vérification" });
    await expect.element(check).toHaveValue("isWorkday");
    await expect
      .element(rule.getByRole("textbox", { name: "Message" }))
      .toHaveValue("Un jour ouvré");

    // Its check changed on Entrée: its message stays, the focus where it was.
    await check.fill("(day) => isWorkday(day)");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('day: z.iso.date().refine((day) => isWorkday(day), "Un jour ouvré"),');
    // Named by its method now: its check is no name.
    const changed = popover.getByRole("group", { name: "Contrainte 1 · refine" });
    await expect
      .element(changed.getByRole("textbox", { name: "Vérification" }), SOON)
      .toHaveFocus();

    // Its message changed, then emptied: zod says its own.
    const message = changed.getByRole("textbox", { name: "Message" });
    await message.fill("Un jour de semaine");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('day: z.iso.date().refine((day) => isWorkday(day), "Un jour de semaine"),');
    await message.fill("");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("day: z.iso.date().refine((day) => isWorkday(day)),");
    await expect.element(message, SOON).toHaveAttribute("placeholder", "Invalid input");

    // Taken off: its chip goes with it.
    await changed.getByRole("button", { name: "Retirer la contrainte 1" }).click();
    await expect.poll(() => formats.at(-1), SOON).toContain("day: z.iso.date(),");
    await expect
      .element(popover.getByRole("group", { name: /^Contrainte 1/ }), SOON)
      .not.toBeInTheDocument();
    await expect.element(fields.getByText("code : refine")).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    // A rule that changes the value reads as its code: it changes in the Code view.
    await fields.getByRole("button", { name: "Contraintes de name" }).click();
    const name = screen.getByRole("dialog", { name: "Contraintes · name" });
    const trim = name.getByRole("group", { name: "Contrainte 1 · trim" });
    await expect.element(trim.getByText(".trim()")).toBeVisible();
    await expect.element(trim.getByText("Elle se change dans la vue Code.")).toBeVisible();
    expect(trim.getByRole("textbox").elements()).toHaveLength(0);
    expect(trim.getByRole("button").elements()).toHaveLength(0);
  });

  it("adds a rule in code to a field from its popover, and one on all the fields (G3)", async () => {
    const { screen, fields } = await chargeWith(`  gift: z.boolean(),
  from: z.date(),
  to: z.date(),`);
    await fields.getByRole("button", { name: "Contraintes de gift" }).click();
    const popover = screen.getByRole("dialog", { name: "Contraintes · gift" });
    const add = popover.getByRole("button", { name: "Contrainte en code" });
    // Échap gives the new rule up, and only it: the popover stays, nothing is written.
    await add.click();
    const check = popover.getByRole("textbox", { name: "Nouvelle contrainte en code" });
    await expect.element(check).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(check).not.toBeInTheDocument();
    await expect.element(add).toHaveFocus();
    expect(formatRequests).toBe(0);

    // Written on Entrée, before how the field is given; the focus back on the button.
    await add.click();
    await check.fill("(gift) => gift");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("gift: z.boolean().refine((gift) => gift),");
    const rule = popover.getByRole("group", { name: "Contrainte 1 · refine" });
    await expect
      .element(rule.getByRole("textbox", { name: "Vérification" }), SOON)
      .toHaveValue("(gift) => gift");
    await expect.element(add).toHaveFocus();
    // Its message, given after.
    await rule.getByRole("textbox", { name: "Message" }).fill("Un cadeau seulement");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('gift: z.boolean().refine((gift) => gift, "Un cadeau seulement"),');
    await expect.element(fields.getByText("code : refine"), SOON).toBeVisible();
    // Read again, the message is what the code says: Échap closes the popover. Before, it would put
    // the message back.
    await expect.poll(() => saves.at(-1), SOON).toContain('"Un cadeau seulement"');
    await userEvent.keyboard("{Escape}");
    await expect.element(popover).not.toBeInTheDocument();

    // On all the fields: under the table, after the schema.
    const whole = screen.getByRole("group", { name: "Contraintes sur l'ensemble" });
    await whole.getByRole("button", { name: "Contrainte sur l'ensemble" }).click();
    await whole
      .getByRole("textbox", { name: "Nouvelle contrainte sur l'ensemble" })
      .fill("(input) => input.to > input.from");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("}).refine((input) => input.to > input.from);");
    await expect
      .element(
        screen
          .getByRole("group", { name: "Contraintes sur l'ensemble · 1" })
          .getByRole("textbox", { name: "Vérification" }),
        SOON,
      )
      .toHaveValue("(input) => input.to > input.from");
  });

  it("says why a rule in code cannot be written, and writes nothing (G3)", async () => {
    const { screen, fields } = await chargeWith(
      '  day: z.iso.date().refine(isWorkday, { message: "Ouvré" }),',
    );
    await fields.getByRole("button", { name: "Contraintes de day" }).click();
    const popover = screen.getByRole("dialog", { name: "Contraintes · day" });
    const rule = popover.getByRole("group", { name: "Contrainte 1 · isWorkday" });
    // A message in code reads as its code: it changes in the Code view.
    await expect.element(rule.getByText('{ message: "Ouvré" }')).toBeVisible();
    expect(rule.getByRole("textbox", { name: "Message" }).elements()).toHaveLength(0);

    const check = rule.getByRole("textbox", { name: "Vérification" });
    await check.fill("isWorkday)");
    await userEvent.keyboard("{Enter}");
    await expect.element(rule.getByText("Cette règle : l'expression ne se lit pas.")).toBeVisible();
    // The first Échap puts the check back, and the popover stays.
    await userEvent.keyboard("{Escape}");
    await expect.element(check).toHaveValue("isWorkday");
    await expect
      .element(rule.getByText("Cette règle : l'expression ne se lit pas."))
      .not.toBeInTheDocument();
    await expect.element(popover).toBeVisible();

    // A new rule that is no expression: said, its field kept to be corrected.
    await popover.getByRole("button", { name: "Contrainte en code" }).click();
    const added = popover.getByRole("textbox", { name: "Nouvelle contrainte en code" });
    await added.fill("a; b");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(popover.getByText("Cette règle : l'expression ne se lit pas."))
      .toBeVisible();
    await expect.element(added).toHaveValue("a; b");
    expect(formatRequests).toBe(0);
  });

  it("renames, types, makes a list or optional, and takes off a field of its own input (G3)", async () => {
    const { fields } = await chargeWith(`  amount: z.int().min(1),
  note: z.string().max(80),`);
    // Renamed when its field is left or on Entrée: the key only, the focus where it was.
    const name = fields.getByRole("textbox", { name: "Nom du champ 1" });
    await name.fill("amount_cents");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain("amount_cents: z.int().min(1),");
    await expect.element(name, SOON).toHaveValue("amount_cents");
    await expect.element(name).toHaveFocus();

    // Another type: its constructor, the constraints of the old one gone.
    await fields.getByRole("combobox", { name: "Type de note" }).selectOptions("nombre");
    await expect.poll(() => formats.at(-1), SOON).toContain("note: z.number(),");
    await expect
      .element(fields.getByRole("combobox", { name: "Type de note" }), SOON)
      .toHaveValue("number");
    // A list, then one that may be left out: after its constraints, before nothing else.
    await fields.getByRole("checkbox", { name: "note : tableau" }).click();
    await expect.poll(() => formats.at(-1), SOON).toContain("note: z.number().array(),");
    await fields.getByRole("checkbox", { name: "amount_cents facultatif" }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("amount_cents: z.int().min(1).optional(),");
    await expect
      .element(fields.getByRole("checkbox", { name: "note : tableau" }), SOON)
      .toBeChecked();

    // Taken off, with its line.
    await fields.getByRole("button", { name: "Retirer le champ note" }).click();
    await expect.poll(() => formats.at(-1), SOON).not.toContain("note:");
    await expect.poll(() => fields.element().querySelectorAll("tbody tr").length, SOON).toBe(1);
    // As typing does: saved as the draft a moment later.
    await expect
      .poll(() => saves.at(-1), SOON)
      .toContain("amount_cents: z.int().min(1).optional(),");
  });

  it("gives a field the type « date », a day as JSON sends it, read again as a date (J14)", async () => {
    const { fields } = await chargeWith("  jour: z.string(),");
    const type = fields.getByRole("combobox", { name: "Type de jour" });
    await type.selectOptions("date");
    // Not z.date(): a request is JSON, which has no Date, and every one was refused.
    await expect.poll(() => formats.at(-1), SOON).toContain("jour: z.iso.date(),");
    await expect.element(type, SOON).toHaveValue("date");
    // The type says it: no chip « date » besides.
    const row = fields.element().querySelector("tbody tr");
    expect([...(row?.querySelectorAll("li") ?? [])].map((chip) => chip.textContent)).toEqual([]);
  });

  // A column, an input and a new event's payload had three lists of types: an uuid was a
  // column's, not an input's, though `chantier_id` is one (test of 2026-12-13, J15).
  it("offers the types of the one list, and says an uuid or an integer by its type, not a chip (J15)", async () => {
    const { fields } = await chargeWith(`  chantier_id: z.string(),
  heures: z.number().int().min(1),`);
    const type = fields.getByRole("combobox", { name: "Type de chantier_id" });
    expect(
      [...(type.element() as HTMLSelectElement).options].map((option) => option.textContent),
    ).toEqual([
      "texte",
      "entier",
      "nombre",
      "booléen",
      "uuid",
      "date",
      "date et heure",
      "liste de choix",
      "objet",
    ]);
    // A whole number is an integer: its type says it, its bounds stay chips.
    await expect
      .element(fields.getByRole("combobox", { name: "Type de heures" }))
      .toHaveValue("int");
    const chips = () =>
      [...fields.element().querySelectorAll("tbody tr")].map((row) =>
        [...row.querySelectorAll("li")].map((chip) => chip.textContent),
      );
    expect(chips()).toEqual([[], ["≥ 1"]]);

    await type.selectOptions("uuid");
    await expect.poll(() => formats.at(-1), SOON).toContain("chantier_id: z.uuid(),");
    await expect.element(type, SOON).toHaveValue("uuid");
    expect(chips()).toEqual([[], ["≥ 1"]]);
  });

  it("adds a field named to be typed over, and makes a list of values of its first value (G3)", async () => {
    const { screen, fields } = await chargeWith("  amount: z.int(),");
    await screen.getByRole("button", { name: "Ajouter un champ" }).click();
    await expect.poll(() => formats.at(-1), SOON).toContain("field: z.string(),");
    // Its name chosen in its field, which has the focus: what is typed replaces it.
    const name = fields.getByRole("textbox", { name: "Nom du champ 2" });
    await expect.element(name, SOON).toHaveFocus();
    await userEvent.keyboard("status{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain("status: z.string(),");

    // A list of values is written with its first value, asked first.
    const written = formats.length;
    const type = fields.getByRole("combobox", { name: "Type de status" });
    await type.selectOptions("liste de choix");
    const first = fields.getByRole("textbox", { name: "Première valeur de status" });
    await expect.element(first).toHaveFocus();
    expect(formats).toHaveLength(written);
    await userEvent.keyboard("paid{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain('status: z.enum(["paid"]),');
    await expect.element(first, SOON).not.toBeInTheDocument();
    await expect
      .poll(() => (type.element() as HTMLSelectElement).selectedOptions[0]?.textContent, SOON)
      .toBe("liste · 1 valeur");

    // Asked and let go: nothing is written, and the type is the field's again.
    const amount = fields.getByRole("combobox", { name: "Type de amount" });
    await amount.selectOptions("liste de choix");
    await fields.getByRole("button", { name: "Annuler la liste" }).click();
    await expect.element(amount).toHaveValue("int");
    expect(formats.at(-1)).toContain("amount: z.int(),");
  });

  it("says under its row why a field cannot change, and writes nothing (G3)", async () => {
    const { fields } = await chargeWith(`  amount: z.int().default(1),
  note: z.string(),`);
    await fields.getByRole("textbox", { name: "Nom du champ 2" }).fill("amount");
    await userEvent.keyboard("{Enter}");
    await expect.element(fields.getByText("Ce schéma a déjà un champ amount."), SOON).toBeVisible();
    await expect
      .element(fields.getByRole("textbox", { name: "Nom du champ 2" }))
      .toHaveAccessibleDescription("Ce schéma a déjà un champ amount.");
    await fields.getByRole("checkbox", { name: "amount facultatif" }).click();
    await expect
      .element(
        fields.getByText(
          "Ce champ a une valeur par défaut : il reste facultatif tant qu'elle est là.",
        ),
        SOON,
      )
      .toBeVisible();
    await expect
      .element(fields.getByRole("checkbox", { name: "amount facultatif" }), SOON)
      .toBeChecked();
    await fields.getByRole("combobox", { name: "Type de amount" }).selectOptions("texte");
    await expect
      .element(
        fields.getByText("Ce champ a une valeur par défaut : il se change dans la vue Code."),
        SOON,
      )
      .toBeVisible();
    expect(formatRequests).toBe(0);
  });

  it("shows the fields of the event that starts it with their type and constraints, when the index read its schema", async () => {
    const at = { from: 0, to: 10, line: 1, endLine: 1 };
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf(
          INDEXED.map((element) =>
            element.kind === "event" && element.name === "order.paid"
              ? {
                  ...element,
                  schema: {
                    fields: [
                      { name: "order_id", type: "text", format: "uuid", code: "z.uuid()", at },
                      {
                        name: "amount",
                        type: "number",
                        int: true,
                        min: { value: 0, exclusive: true },
                        code: "z.int().positive()",
                        at,
                      },
                    ],
                  },
                }
              : element,
          ),
        ),
      ),
    );
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const fields = screen.getByRole("table", { name: "Champs de l'entrée" });
    const rows = () =>
      [...fields.element().querySelectorAll("tbody tr")].map((row) => [
        ...[...row.querySelectorAll("th, td")].slice(0, 4).map((cell) => cell.textContent),
        [...row.querySelectorAll("li")].map((chip) => chip.textContent),
      ]);
    await expect.poll(rows, SOON).toEqual([
      ["order_id", "uuid", "non", "non", []],
      ["amount", "entier", "non", "non", ["> 0"]],
    ]);
    // Read only here: they change in the event's file.
    await expect
      .poll(() => screen.getByRole("region", { name: "Entrée" }).element().textContent, SOON)
      .toContain("ses champs se changent dans son fichier");
  });

  it("shows the documentation of the fields of the event that starts it, read only (G3)", async () => {
    const at = { from: 0, to: 10, line: 1, endLine: 1 };
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf(
          INDEXED.map((element) =>
            element.kind === "event" && element.name === "order.paid"
              ? {
                  ...element,
                  schema: {
                    fields: [
                      {
                        name: "order_id",
                        type: "text",
                        format: "uuid",
                        description: "La commande payée\nune fois",
                        code: 'z.uuid().describe("…")',
                        at,
                      },
                      { name: "amount", type: "number", code: "z.number()", at },
                    ],
                  },
                }
              : element,
          ),
        ),
      ),
    );
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const fields = screen.getByRole("table", { name: "Champs de l'entrée" });
    // A column of its own once a field has some; the button of those that have one only.
    await expect
      .poll(
        () => [...fields.element().querySelectorAll("thead th")].map((th) => th.textContent),
        SOON,
      )
      .toEqual(["Champ", "Type", "Tableau", "Facultatif", "Contraintes", "Documentation"]);
    expect(fields.getByRole("button", { name: "Documentation de amount" }).query()).toBeNull();
    await fields.getByRole("button", { name: "Documentation de order_id" }).click();
    const popover = screen.getByRole("dialog", { name: "Documentation · order_id" });
    await expect.element(popover.getByText(/^La commande payée\s+une fois$/)).toBeVisible();
    // Read only here: it changes in the event's file.
    expect(popover.getByRole("textbox").query()).toBeNull();
  });

  // Under Windows, a select changes at each arrow: the event was written at each one.
  it("writes an event browsed with the arrows once the list is left, in one write", async () => {
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const event = screen.getByRole("combobox", { name: "Événement" });
    await expect.element(event).toHaveValue("order.paid");
    await event.click();
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(event).toHaveValue("order.shipped");
    expect(formatRequests).toBe(0);
    await userEvent.keyboard("{Tab}");
    await expect.poll(() => formats.at(-1), SOON).toContain("event: orderShippedEvent.name");
    expect(formats).toHaveLength(1);
    await expect.poll(() => saves.at(-1), SOON).toContain("orderShippedEvent.schema");
  });

  it("writes a setting and the documentation as written when the formatter cannot be had, what is typed next kept", async () => {
    formatter = "down";
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await screen.getByRole("combobox", { name: "Événement" }).selectOptions("order.shipped");
    await expect.poll(code, SOON).toContain("event: orderShippedEvent.name");
    expect(code()).not.toContain("// formatted");
    // A formatter that cannot be had says nothing.
    expect(formatStatus().textContent).toBe("");

    await screen.getByRole("tab", { name: "Documentation" }).click();
    const source = screen.getByRole("textbox", { name: "Source" });
    await source.click();
    await userEvent.keyboard("Payer");
    await expect.poll(code, SOON).toContain('description: "Payer",');
    await userEvent.keyboard(" la commande");
    await expect.poll(code, SOON).toContain('description: "Payer la commande",');
    expect(source.element().textContent).toContain("Payer la commande");
    expect(code()).not.toContain("// formatted");
    expect(formatStatus().textContent).toBe("");
    // Its save landed: left waiting, the pane gone would send it in the test after.
    await expect.poll(() => saves.at(-1), SOON).toContain("Payer la commande");
  });

  it("says the fields of the old event the new one has not: the code that reads them is to change", async () => {
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const event = screen.getByRole("combobox", { name: "Événement" });
    await event.selectOptions("order.shipped");
    const lost = screen.getByText(
      "order.shipped n'a pas le champ amount de order.paid : le code de ce workflow qui le lit ne se compilera plus. Corrigez-le dans la vue Code.",
    );
    await expect.element(lost, SOON).toBeVisible();
    await expect.poll(code, SOON).toContain("event: orderShippedEvent.name");

    // Back to an event that has them all: nothing to say.
    await event.selectOptions("order.paid");
    await expect.poll(code, SOON).toContain("event: orderPaidEvent.name");
    await expect.poll(() => lost.query(), SOON).toBeNull();
    // Its save landed: left waiting, the pane gone would send it in the test after.
    await expect.poll(() => saves.at(-1), SOON).toContain("event: orderPaidEvent.name");
  });

  it("says the fields of the event the code was written for that a second new one has not", async () => {
    // An event that lacks amount too.
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            kind: "event",
            path: "apps/api/src/orders/events/order-cancelled.event.ts",
            at: AT,
            declaredAs: "orderCancelledEvent",
            name: "order.cancelled",
            fields: ["order_id"],
          },
        ]),
      ),
    );
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const event = screen.getByRole("combobox", { name: "Événement" });
    await event.selectOptions("order.shipped");
    await expect
      .element(screen.getByText(/^order\.shipped n'a pas le champ amount de order\.paid/), SOON)
      .toBeVisible();
    await expect.poll(code, SOON).toContain("event: orderShippedEvent.name");

    // The code still reads amount: what it was written for is said, not what it names now.
    await event.selectOptions("order.cancelled");
    await expect.poll(code, SOON).toContain("event: orderCancelledEvent.name");
    const lost = screen.getByText(/^order\.cancelled n'a pas le champ amount de order\.paid/);
    await expect.element(lost, SOON).toBeVisible();

    // Back to the event it was written for: nothing to say.
    await event.selectOptions("order.paid");
    await expect.poll(code, SOON).toContain("event: orderPaidEvent.name");
    await expect.poll(() => lost.query(), SOON).toBeNull();
    // Its save landed: left waiting, the pane gone would send it in the test after.
    await expect.poll(() => saves.at(-1), SOON).toContain("event: orderPaidEvent.name");
  });

  it("says no more of the fields lost once the code is back on the old event, the draft given up", async () => {
    keepDrafts();
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const event = screen.getByRole("combobox", { name: "Événement" });
    await event.selectOptions("order.shipped");
    const lost = screen.getByText(/^order\.shipped n'a pas le champ amount/);
    await expect.element(lost, SOON).toBeVisible();
    await expect.poll(() => saves.at(-1), SOON).toContain("event: orderShippedEvent.name");

    await giveUpDraft(screen);
    await expect.poll(code, SOON).toContain("event: orderPaidEvent.name");
    await expect.element(event).toHaveValue("order.paid");
    await expect.poll(() => lost.query(), SOON).toBeNull();
  });

  it("says no more of the fields lost once Ctrl Z in the code takes the event back", async () => {
    // The code back as read: its draft is given up.
    keepDrafts();
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await screen.getByRole("combobox", { name: "Événement" }).selectOptions("order.shipped");
    const lost = screen.getByText(/^order\.shipped n'a pas le champ amount/);
    await expect.element(lost, SOON).toBeVisible();
    await expect.poll(code, SOON).toContain("event: orderShippedEvent.name");

    await screen.getByRole("tab", { name: "Étapes" }).click();
    await screen.getByRole("button", { name: "Code", exact: true }).click();
    await userEvent.click(document.querySelector(".cm-content")!);
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.poll(code, SOON).toContain("event: orderPaidEvent.name");
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await expect
      .element(screen.getByRole("combobox", { name: "Événement" }))
      .toHaveValue("order.paid");
    expect(lost.query()).toBeNull();
  });

  it("gives up the draft once a choice the switch held behind a write on its way has landed", async () => {
    const { drafts, holdDiscards } = keepDrafts();
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await screen.getByRole("textbox", { name: "Nom" }).fill("Payer");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => drafts.get(PAY_ORDER), SOON).toContain('name: "Payer",');
    // No, on its way to the formatter; yes, chosen again meanwhile, written after it.
    const release = holdFormat();
    const undoes = screen.getByRole("switch", { name: /Défaire ce qui a été fait/ });
    await undoes.click();
    await expect.poll(() => formatRequests, SOON).toBe(2);
    await undoes.click();
    const discard = holdDiscards();
    await giveUpDraft(screen);
    await pause(200);
    release();
    await pause(1500);
    discard();

    await expect.poll(code, SOON).toContain('name: "Payer une commande",');
    await pause(1200);
    expect(drafts.has(PAY_ORDER)).toBe(false);
    expect(code()).toContain('name: "Payer une commande",');
    expect(code()).not.toContain("rollbackOnFailure");
  });

  it("knows the event of a package that starts it, as the chart does", async () => {
    const screen = await open(BILL_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await expect
      .element(screen.getByRole("button", { name: /^Modifier invoice\.sent/ }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("combobox", { name: "Événement" }))
      .toHaveValue("invoice.sent");
    await expect
      .element(
        screen.getByText("Aucun champ lu dans son schéma : ouvrez son fichier pour le voir."),
      )
      .toBeVisible();
    expect(screen.getByText(/n'est pas dans l'index/).query()).toBeNull();
  });

  it("opens the event that starts it, and comes back on its settings", async () => {
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await screen.getByRole("button", { name: /^Modifier order\.paid/ }).click();
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "order-paid.event.ts" }), SOON)
      .toBeVisible();

    screen.router.history.back();
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "pay-order.workflow.ts" }), SOON)
      .toBeVisible();
    await expect
      .element(screen.getByRole("tab", { name: "Réglages" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByRole("combobox", { name: "Événement" })).toBeVisible();
  });

  it("says what the formatter said, and what a new event lacks, in regions a screen reader has before them", async () => {
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const choice = screen.getByRole("combobox", { name: "Événement" });
    await expect.element(choice).toBeVisible();
    const statuses = (within: ParentNode = document) => [
      ...within.querySelectorAll<HTMLElement>('[role="status"]'),
    ];
    // The one under the event, and the one above the tabs.
    const settings = screen.getByRole("tabpanel", { name: "Réglages" }).element();
    const lacks = statuses(settings).find((status) =>
      status.parentElement?.contains(choice.element()),
    );
    const tabs = screen.getByRole("tablist", { name: "Parties du workflow" }).element();
    const formatted = statuses().find((status) => status.nextElementSibling === tabs.parentElement);
    // Empty, each is drawn: in the accessibility tree, what comes in it is read.
    for (const region of [lacks, formatted]) {
      expect(region).toBeDefined();
      expect(region!.textContent).toBe("");
      expect(getComputedStyle(region!).display).not.toBe("none");
    }
    // Each says what comes in that same region.
    await choice.selectOptions("order.shipped");
    await expect.poll(() => lacks!.textContent, SOON).toContain("n'a pas le champ amount");
    formatter = "invalid";
    await screen.getByRole("textbox", { name: "Nom" }).fill("Payer");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formatted!.textContent, SOON).toContain("Écrit sans mise en forme");
  });

  it("shows what the formatter said of a setting on its tab, the drawer of a step kept behind it", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    await expect.element(drawer).toBeVisible();
    await screen.getByRole("tab", { name: "Réglages" }).click();
    // Where it is said is in the page before it: a screen reader reads it as it comes.
    const live = [...document.querySelectorAll('[role="status"]')];
    formatter = "invalid";
    await screen.getByRole("textbox", { name: "Nom" }).fill("Expédier");
    await userEvent.keyboard("{Enter}");
    await expect.poll(code, SOON).toContain('name: "Expédier"');
    const region = formatStatus();
    await expect.poll(() => region.textContent, SOON).toMatch(/^Écrit sans mise en forme/);
    const said = region.firstElementChild as HTMLElement;
    await expect.element(said).toBeVisible();
    expect(said.getBoundingClientRect().width).toBeGreaterThan(1);
    expect(live).toContain(region);

    // An Échap typed in another tab is not for the drawer behind it.
    await screen.getByRole("tab", { name: "Documentation" }).click();
    await screen.getByRole("textbox", { name: "Source" }).click();
    await userEvent.keyboard("{Escape}");
    await screen.getByRole("tab", { name: "Étapes" }).click();
    await expect.element(drawer).toBeVisible();
  });

  it("says why a field of a step's drawer left for another tab was refused, back on its steps", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    const attempts = drawer.getByRole("textbox", { name: "Essais" });
    await attempts.fill("0");
    // Left for another tab: the field writes what is typed in it, which the writer refuses.
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await screen.getByRole("tab", { name: "Étapes" }).click();
    await expect
      .poll(() => drawer.getByRole("alert").query()?.textContent, SOON)
      .toContain("Le nombre d'essais est un entier, au moins 1.");
    await expect.element(attempts).toHaveValue("0");
    expect(code()).toContain("@Step({ attempts: 3 })");
    expect(formatRequests).toBe(0);
  });

  it("says why a name was refused when its tab is left and taken again, what is typed kept", async () => {
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const name = screen.getByRole("textbox", { name: "Nom" });
    await name.fill("   ");
    await screen.getByRole("tab", { name: "Documentation" }).click();
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await expect
      .element(screen.getByText("Un workflow a un nom, sur une ligne."), SOON)
      .toBeVisible();
    await expect.element(name).toHaveValue("   ");
    expect(formatRequests).toBe(0);
  });

  it("keeps the name written when its tab is left and taken again while it is written", async () => {
    const release = holdFormat();
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const name = screen.getByRole("textbox", { name: "Nom" });
    await name.fill("Payer");
    await screen.getByRole("tab", { name: "Documentation" }).click();
    await expect.poll(() => formatRequests, SOON).toBe(1);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await expect.element(name).toHaveValue("Payer");
    release();
    await expect.poll(code, SOON).toContain('name: "Payer",');
    await expect.element(name).toHaveValue("Payer");
  });

  it("shows read only a name the code gives as a whole, which no typed value replaces", async () => {
    for (const [settings, written] of [
      ["name,", "name"],
      ["...defaults,", "...defaults"],
    ] as const) {
      payOrder = PAY.replace(
        "type Input",
        'const name = "Payer";\nconst defaults = { name: "Payer" } as const;\n\ntype Input',
      ).replace('name: "Payer une commande",', settings);
      const screen = await open(PAY_ORDER);
      await screen.getByRole("tab", { name: "Réglages" }).click();
      const identity = screen.getByRole("region", { name: "Identité" });
      await expect
        .poll(() => identity.query()?.textContent, SOON)
        .toContain(`Écrit en code : ${written}. Modifiez-le dans la vue Code.`);
      expect(screen.getByRole("textbox", { name: "Nom" }).query(), written).toBeNull();
      await screen.unmount();
    }
    expect(formatRequests).toBe(0);
  });

  it("shows read only the event of a workflow whose input is not that event's schema", async () => {
    for (const [path, started, text] of [
      // An event named by a string, and no input.
      [WATCH_ORDER, "order.shipped", undefined],
      // A schema of its own.
      [LEGACY_SYNC, "legacy.sync_requested", undefined],
      // Its input the event's schema, but a spread after it may give another.
      [
        PAY_ORDER,
        "order.paid",
        PAY.replace("type Input", "const overrides = {};\n\ntype Input").replace(
          "input: orderPaidEvent.schema,",
          "input: orderPaidEvent.schema,\n  ...overrides,",
        ),
      ],
      // Its input the event's schema, but its run typed by hand: tsc would not tie them.
      [
        PAY_ORDER,
        "order.paid",
        PAY.replace(
          "type Input = z.output<typeof orderPaidEvent.schema>;",
          "interface Input {\n  order_id: string;\n  amount: number;\n}",
        ),
      ],
    ] as const) {
      if (text !== undefined) payOrder = text;
      const screen = await open(path);
      await screen.getByRole("tab", { name: "Réglages" }).click();
      const event = screen.getByRole("textbox", { name: "Événement" });
      await expect.element(event, SOON).toHaveValue(started);
      await expect.element(event).toHaveAttribute("readonly");
      // What holds in each case: not that its input is not the event's schema.
      await expect
        .element(event)
        .toHaveAccessibleDescription(
          /Cet événement se change dans la vue Code, avec l'entrée du workflow : l'outil ne la lit pas comme tirée de lui\./,
        );
      expect(screen.getByRole("combobox", { name: "Événement" }).query(), path).toBeNull();
      // Its input is not said to come from the event, nor to change in the event's file.
      const input = screen.getByRole("region", { name: "Entrée" });
      expect(input.element().textContent, path).not.toContain("L'entrée vient de l'événement");
      // A schema of its own shows its fields, which change in their table (G3); another input
      // changes in its code.
      if (path === LEGACY_SYNC) {
        expect(
          input.getByRole("table", { name: "Champs de l'entrée" }).query(),
          path,
        ).not.toBeNull();
        expect(
          input.getByRole("button", { name: "Ajouter un champ" }).query(),
          path,
        ).not.toBeNull();
      } else {
        expect(input.element().textContent, path).toContain(
          "Son entrée se modifie dans la vue Code",
        );
      }
      expect(screen.getByRole("button", { name: /^Modifier / }).query(), path).toBeNull();
      await screen.unmount();
    }
    expect(formatRequests).toBe(0);
  });

  it("merges a draft with the name its field writes on the way to « Fusionner »", async () => {
    const draft = staleDraft();
    // The write lands first, or after the merge would have: the merge waits for it either way.
    for (const held of [false, true]) {
      draft.stored = PAY;
      draft.stale = true;
      draft.merged.length = 0;
      const release = held ? holdFormat() : undefined;
      const screen = await open(PAY_ORDER);
      await screen.getByRole("tab", { name: "Réglages" }).click();
      await screen.getByRole("textbox", { name: "Nom" }).fill("Payer");
      await screen.getByRole("button", { name: "Fusionner" }).click();
      if (release) {
        await pause(400);
        release();
      }
      await expect.poll(code, SOON).toContain("version: 2");
      // No save of the text of before the merge comes after it.
      await pause(1500);
      expect(code(), `held: ${held}`).toContain("version: 2");
      expect(code(), `held: ${held}`).toContain('name: "Payer",');
      expect(draft.stored, `held: ${held}`).toContain("version: 2");
      expect(draft.stored, `held: ${held}`).toContain('name: "Payer",');
      // The draft the server merged held the name.
      expect(draft.merged, `held: ${held}`).toHaveLength(1);
      expect(draft.merged[0], `held: ${held}`).toContain('name: "Payer",');
      expect(screen.getByText(/Le code a changé pendant la modification/).query()).toBeNull();
      await screen.unmount();
    }
  });

  it("takes no key in the code while « Fusionner » runs: the merge stays, on its own base", async () => {
    const draft = staleDraft(1500);
    const screen = await open(PAY_ORDER);
    await screen.getByRole("button", { name: "Code", exact: true }).click();
    // A save a test before left waiting may land here, on HEAD: only those from the click count.
    const before = draft.bases.length;
    await screen.getByRole("button", { name: "Fusionner" }).click();
    const content = () => document.querySelector(".cm-content")!;
    // Read only while the server merges, as a screen reader is told; the notice says why.
    await expect.poll(() => content().getAttribute("aria-readonly")).toBe("true");
    await expect.element(screen.getByRole("button", { name: "Fusion…" })).toBeDisabled();
    await userEvent.click(content());
    await userEvent.keyboard("{Control>}{End}{/Control}// typed during the merge");
    // Past the pause before a save.
    await pause(800);
    await expect.poll(code, SOON).toContain("version: 2");
    await pause(1500);
    expect(code()).toContain("version: 2");
    expect(code()).not.toContain("typed during the merge");
    expect(draft.stored).toContain("version: 2");
    // No save of the text of before the merge, on the base of before it.
    expect(draft.bases.slice(before)).not.toContain(HEAD);
    // Merged, the code takes keys again.
    expect(content().getAttribute("aria-readonly")).toBeNull();
    await userEvent.click(content());
    await userEvent.keyboard("{Control>}{End}{/Control}// after");
    await expect.poll(code, SOON).toContain("// after");
    // Its save landed: left waiting, the pane gone would send it in the test after.
    await expect.poll(() => draft.stored, SOON).toContain("// after");
  });

  it("takes no key in the file opened again while « Fusionner » runs: the merge stays, on its own base", async () => {
    const draft = staleDraft(2500);
    const screen = await open(PAY_ORDER);
    await screen.getByRole("button", { name: "Code", exact: true }).click();
    const before = draft.bases.length;
    await screen.getByRole("button", { name: "Fusionner" }).click();
    // Another file, then this one again, before the server answers: a pane of its own.
    for (const path of [REFUND_ORDER, PAY_ORDER]) {
      await screen.router.navigate({
        to: "/projects/$project/editor",
        params: { project: "boutique" },
        search: { path },
      });
    }
    const content = () => document.querySelector(".cm-content")!;
    await expect.poll(code, SOON).toContain('slug: "pay-order"');
    // Read only there too, and the notice says why: no second merge is offered.
    await expect.poll(() => content().getAttribute("aria-readonly")).toBe("true");
    await expect.element(screen.getByRole("button", { name: "Fusion…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Fusionner" }).query()).toBeNull();
    await userEvent.click(content());
    await userEvent.keyboard("{Control>}{End}{/Control}// typed in the pane opened again");
    await expect.poll(() => draft.merged.length, { timeout: 8000 }).toBe(1);
    await expect.poll(code, SOON).toContain("version: 2");
    await pause(1500);
    expect(code()).not.toContain("typed in the pane opened again");
    expect(draft.stored).toContain("version: 2");
    expect(draft.stored).not.toContain("typed in the pane opened again");
    expect(draft.bases.slice(before)).not.toContain(HEAD);
    // Merged, it takes keys again, written in the merged code and saved on its base.
    expect(content().getAttribute("aria-readonly")).toBeNull();
    await userEvent.click(content());
    await userEvent.keyboard("{Control>}{End}{/Control}// after");
    await expect.poll(() => draft.stored, SOON).toContain("// after");
    expect(draft.stored).toContain("version: 2");
    expect(draft.bases.at(-1)).toBe("b".repeat(40));
  });

  it("takes back with Ctrl Z what is typed after « Fusionner », never the merge", async () => {
    const draft = staleDraft();
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await screen.getByRole("textbox", { name: "Nom" }).fill("Payer");
    await screen.getByRole("button", { name: "Fusionner" }).click();
    await expect.poll(code, SOON).toContain("version: 2");
    expect(code()).toContain('name: "Payer",');
    await screen.getByRole("tab", { name: "Étapes" }).click();
    await screen.getByRole("button", { name: "Code", exact: true }).click();
    const content = document.querySelector<HTMLElement>(".cm-content")!;
    await userEvent.click(content);
    await userEvent.keyboard("{Control>}{End}{/Control}// after");
    await expect.poll(code, SOON).toContain("// after");
    // Once for what was typed, once more for nothing: the history starts at the merged text.
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.poll(code, SOON).not.toContain("// after");
    await userEvent.keyboard("{Control>}z{/Control}");
    // Past the pause before a save.
    await pause(1500);
    expect(code()).toContain("version: 2");
    expect(code()).toContain('name: "Payer",');
    expect(draft.stored).toContain("version: 2");
    expect(draft.stored).toContain('name: "Payer",');
    expect(draft.stored).not.toContain("// after");
  });

  it("takes no setting nor documentation while « Fusionner » runs, then takes them again", async () => {
    staleDraft(1500);
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await screen.getByRole("button", { name: "Fusionner" }).click();
    const name = screen.getByRole("textbox", { name: "Nom" });
    const undoes = screen.getByRole("switch", { name: /Défaire ce qui a été fait/ });
    await expect.element(name).toBeDisabled();
    await expect.element(undoes).toBeDisabled();
    await expect.element(screen.getByRole("button", { name: "Fusion…" })).toBeDisabled();
    await screen.getByRole("tab", { name: "Documentation" }).click();
    const source = screen.getByRole("textbox", { name: "Source" });
    await expect.element(source).toHaveAttribute("readonly");
    await expect.poll(code, SOON).toContain("version: 2");
    await expect.element(source).not.toHaveAttribute("readonly");
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await expect.element(name).toBeEnabled();
    await expect.element(name).toHaveValue("Payer une commande");
    await expect.element(undoes).toBeEnabled();
    expect(formatRequests).toBe(0);
  });

  it("keeps « Fusion… » in sight while it merges a name written on the way to it", async () => {
    const draft = staleDraft(1500);
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const name = screen.getByRole("textbox", { name: "Nom" });
    await name.fill("Payer");
    await screen.getByRole("button", { name: "Fusionner" }).click();
    // The name lands before the server merges: the notice stays, and says why nothing is written.
    await expect.poll(code, SOON).toContain('name: "Payer",');
    expect(code()).not.toContain("version: 2");
    await expect.element(screen.getByRole("button", { name: "Fusion…" })).toBeDisabled();
    await expect.element(name).toBeDisabled();
    await expect.poll(code, SOON).toContain("version: 2");
    expect(draft.merged[0]).toContain('name: "Payer",');
  });

  it("offers « Fusionner » again when the merge fails once what was typed is saved", async () => {
    const draft = staleDraft(300);
    worker.use(
      http.post(
        "*/projects/:projectId/repository/drafts/merge",
        () =>
          HttpResponse.json(
            { statusCode: 503, problem: "executor_unavailable", message: "Down" },
            { status: 503 },
          ),
        { once: true },
      ),
    );
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await screen.getByRole("textbox", { name: "Nom" }).fill("Payer");
    const regions = new Set(document.querySelectorAll('[role="status"]'));
    await screen.getByRole("button", { name: "Fusionner" }).click();
    // The name is in the draft: the merge failed, not the save, and it is offered again.
    await expect.poll(() => draft.stored, SOON).toContain('name: "Payer",');
    const failed = screen.getByText(
      "Fusion impossible : Le serveur d'exécution ne répond pas : réessayez dans un instant.",
    );
    await expect.element(failed).toBeVisible();
    // Said as it comes: in a live region that was there before it.
    expect(regions.has(failed.element().closest('[role="status"]')!)).toBe(true);
    expect(screen.getByText(/Brouillon non enregistré/).query()).toBeNull();
    const again = screen.getByRole("button", { name: "Fusionner" });
    await expect.element(again).toBeEnabled();
    await again.click();
    await expect.poll(code, SOON).toContain("version: 2");
    expect(code()).toContain('name: "Payer",');
    expect(draft.merged).toHaveLength(1);
    expect(draft.merged[0]).toContain('name: "Payer",');
    expect(screen.getByText(/Fusion impossible/).query()).toBeNull();
  });

  it("offers no « Fusionner » when what was typed could not be saved: a merge would drop it", async () => {
    const draft = staleDraft(300);
    worker.use(
      http.put(
        "*/projects/:projectId/repository/drafts",
        () =>
          HttpResponse.json(
            { statusCode: 503, problem: "executor_unavailable", message: "Down" },
            { status: 503 },
          ),
        { once: true },
      ),
    );
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await screen.getByRole("textbox", { name: "Nom" }).fill("Payer");
    await screen.getByRole("button", { name: "Fusionner" }).click();
    await expect
      .element(
        screen.getByText(
          "Brouillon non enregistré : Le serveur d'exécution ne répond pas : réessayez dans un instant.",
        ),
      )
      .toBeVisible();
    // The code still holds the name, which no merge took: none is offered to drop it.
    expect(code()).toContain('name: "Payer",');
    expect(draft.merged).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Fusionner" }).query()).toBeNull();
  });

  it("says how « Fusionner » went, and leaves the focus in the pane once its notice goes", async () => {
    staleDraft();
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const regions = new Set(document.querySelectorAll('[role="status"]'));
    const merge = screen.getByRole("button", { name: "Fusionner" });
    await merge.click();
    const said = screen.getByText("Fusionné sans conflit avec le code de la branche.");
    await expect.element(said, SOON).toBeVisible();
    expect(regions.has(said.element().closest('[role="status"]')!)).toBe(true);
    // The notice of the stale draft goes, its button with the focus: the tab in sight takes it,
    // not the page.
    await expect.element(screen.getByRole("button", { name: /^Fusion/ })).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Réglages" }).element());
  });

  it("keeps « Fusionner » offered once what is typed in a stale draft is saved, and merges it", async () => {
    const draft = staleDraft();
    // A name written in Réglages, or a key in the code: saved, the draft still behind the branch.
    for (const way of ["name", "code"]) {
      draft.stored = PAY;
      draft.stale = true;
      draft.merged.length = 0;
      const screen = await open(PAY_ORDER);
      const typed = way === "name" ? 'name: "Payer",' : "// typed";
      if (way === "name") {
        await screen.getByRole("tab", { name: "Réglages" }).click();
        await screen.getByRole("textbox", { name: "Nom" }).fill("Payer");
        await userEvent.keyboard("{Enter}");
      } else {
        await screen.getByRole("button", { name: "Code", exact: true }).click();
        await userEvent.click(document.querySelector(".cm-content")!);
        await userEvent.keyboard(`{Control>}{End}{/Control}${typed}`);
      }
      await expect.poll(() => draft.stored, SOON).toContain(typed);
      const merge = screen.getByRole("button", { name: "Fusionner" });
      await expect.element(merge, SOON).toBeEnabled();
      await merge.click();
      await expect.poll(code, SOON).toContain("version: 2");
      expect(code(), way).toContain(typed);
      expect(draft.merged, way).toHaveLength(1);
      expect(draft.merged[0], way).toContain(typed);
      await screen.unmount();
    }
  });

  it("merges nothing after a save on its way as « Fusionner » is clicked fails: the merge would drop it", async () => {
    const draft = staleDraft(300);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    onTestFinished(() => release());
    let sent = false;
    worker.use(
      http.put(
        "*/projects/:projectId/repository/drafts",
        async () => {
          sent = true;
          await held;
          return HttpResponse.json(
            { statusCode: 503, problem: "executor_unavailable", message: "Down" },
            { status: 503 },
          );
        },
        { once: true },
      ),
    );
    const screen = await open(PAY_ORDER);
    await screen.getByRole("button", { name: "Code", exact: true }).click();
    await userEvent.click(document.querySelector(".cm-content")!);
    await userEvent.keyboard("{Control>}{End}{/Control}// typed");
    // Its save is on its way, nothing more waits: « Fusionner » is offered, and waits for it.
    await expect.poll(() => sent, SOON).toBe(true);
    await screen.getByRole("button", { name: "Fusionner" }).click();
    release();
    await expect
      .element(
        screen.getByText(
          "Brouillon non enregistré : Le serveur d'exécution ne répond pas : réessayez dans un instant.",
        ),
      )
      .toBeVisible();
    await pause(600);
    expect(draft.merged).toHaveLength(0);
    expect(code()).toContain("// typed");
    expect(screen.getByRole("button", { name: "Fusionner" }).query()).toBeNull();
  });

  it("writes the documentation typed as « Fusionner » starts before the server merges: nothing waits under the lock, the file left meanwhile", async () => {
    const draft = staleDraft(2500);
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Documentation" }).click();
    const source = screen.getByRole("textbox", { name: "Source" });
    await source.click();
    await userEvent.keyboard("a");
    // Leaving the source for the button writes « a », held: the merge waits for it.
    const release = holdFormat();
    await screen.getByRole("button", { name: "Fusionner" }).click();
    await expect.poll(() => formatRequests, SOON).toBe(1);
    // A key typed meanwhile, the source still in focus as the lock comes: the lock leaves it, and
    // what it holds is written first.
    await source.click();
    await userEvent.keyboard("b");
    await pause(100);
    release();
    await expect.element(source).toHaveAttribute("readonly");
    expect(code()).toContain('description: "ab",');
    // Another file, while the server merges: nothing of this one waits to be written, and no loss
    // is said, not even for the moment a notice shows.
    let lossSaid = false;
    const watch = new MutationObserver(() => {
      if (document.body.textContent?.includes("La documentation tapée pendant la fusion")) {
        lossSaid = true;
      }
    });
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    onTestFinished(() => watch.disconnect());
    await screen.router.navigate({
      to: "/projects/$project/editor",
      params: { project: "boutique" },
      search: { path: REFUND_ORDER },
    });
    await expect.poll(() => draft.merged.length, { timeout: 8000 }).toBe(1);
    expect(draft.merged[0]).toContain('description: "ab",');
    await expect.poll(() => draft.stored, SOON).toContain("version: 2");
    expect(draft.stored).toContain('description: "ab",');
    expect(lossSaid).toBe(false);
  });

  it("says the documentation that waits under the lock lost when the file is left during the merge", async () => {
    const draft = staleDraft(2500);
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Documentation" }).click();
    const source = screen.getByRole("textbox", { name: "Source" });
    await source.click();
    await userEvent.keyboard("a");
    const release = holdFormat();
    await screen.getByRole("button", { name: "Fusionner" }).click();
    await expect.poll(() => formatRequests, SOON).toBe(1);
    // Typed, then the menu « Lien » opened as the lock comes: what waits is written with the link,
    // or once the menu closes; the lock holds it.
    await source.click();
    await userEvent.keyboard("b");
    await screen.getByRole("button", { name: "Lien" }).click();
    await expect
      .element(screen.getByRole("searchbox", { name: "Chercher un élément du projet" }))
      .toHaveFocus();
    release();
    await expect.element(source).toHaveAttribute("readonly");
    await screen.router.navigate({
      to: "/projects/$project/editor",
      params: { project: "boutique" },
      search: { path: REFUND_ORDER },
    });
    await expect
      .element(
        screen.getByText(
          "La documentation tapée pendant la fusion de pay-order.workflow.ts n'a pas pu s'écrire : tapez-la de nouveau.",
        ),
      )
      .toBeInTheDocument();
    await expect.poll(() => draft.merged.length, { timeout: 8000 }).toBe(1);
    expect(draft.merged[0]).toContain('description: "a",');
  });

  it("writes the name typed as « Fusionner » starts before the server merges: the lock leaves its field", async () => {
    const draft = staleDraft(1500);
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Documentation" }).click();
    await screen.getByRole("textbox", { name: "Source" }).click();
    await userEvent.keyboard("a");
    const release = holdFormat();
    await screen.getByRole("button", { name: "Fusionner" }).click();
    await expect.poll(() => formatRequests, SOON).toBe(1);
    // Typed in Nom while « a » is on its way, and not left: the lock would disable it.
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const name = screen.getByRole("textbox", { name: "Nom" });
    await name.fill("Payer vite");
    release();
    await expect.element(name).toBeDisabled();
    await expect.poll(() => draft.merged.length, SOON).toBe(1);
    expect(draft.merged[0]).toContain('name: "Payer vite",');
    expect(draft.merged[0]).toContain('description: "a",');
    await expect.poll(code, SOON).toContain("version: 2");
    expect(code()).toContain('name: "Payer vite",');
    await expect.element(name).toBeEnabled();
    await expect.element(name).toHaveValue("Payer vite");
  });

  it("writes a setting of a step typed as « Fusionner » starts before the server merges", async () => {
    const text = TEXT.replace('slug: "ship-order",', 'slug: "ship-order", version: 1,');
    const draft = staleDraft(1500, { path: SHIP_ORDER, text });
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    const drawer = screen.getByRole("complementary", { name: "label · Appel HTTP" });
    await drawer.getByRole("textbox", { name: "Essais" }).fill("5");
    // Leaving Essais for the button writes it, held: typed in the next field meanwhile.
    const release = holdFormat();
    await screen.getByRole("button", { name: "Fusionner" }).click();
    await expect.poll(() => formatRequests, SOON).toBe(1);
    const backoff = drawer.getByRole("textbox", { name: "Délai entre les essais" });
    await backoff.fill("2s");
    release();
    await expect.element(backoff).toBeDisabled();
    await expect.poll(() => draft.merged.length, SOON).toBe(1);
    expect(draft.merged[0]).toContain('@Step({ attempts: 5, backoff: "2s" })');
    await expect.poll(code, SOON).toContain("version: 2");
    expect(code()).toContain('@Step({ attempts: 5, backoff: "2s" })');
  });

  it("keeps the drawer of a part as it is while « Fusionner » runs: disabled, what is typed in it kept", async () => {
    const text = TEXT.replace('slug: "ship-order",', 'slug: "ship-order", version: 1,');
    staleDraft(1500, { path: SHIP_ORDER, text });
    const screen = await open();
    await screen.getByRole("button", { name: /^input\.order_id est vide Si/ }).click();
    const drawer = screen.getByRole("complementary", { name: /· Si$/ });
    const condition = drawer.getByRole("group", { name: "Condition", exact: true });
    await condition.getByRole("button", { name: "Référence" }).click();
    const reference = condition.getByRole("combobox");
    await reference.fill("order.paid");
    await userEvent.keyboard("{Enter}");
    const refusal = drawer.getByText("La condition : order n'est pas un nom connu à cet endroit.");
    await expect.element(refusal, SOON).toBeVisible();
    await screen.getByRole("button", { name: "Fusionner" }).click();
    await expect.element(screen.getByRole("button", { name: "Fusion…" })).toBeDisabled();
    // While it merges, the drawer and the pile stay as they are, nothing in them written.
    await expect.element(reference).toHaveAttribute("readonly");
    await expect.element(condition.getByRole("button", { name: "Expression" })).toBeDisabled();
    await expect.element(drawer.getByRole("button", { name: "Supprimer" })).toBeDisabled();
    await expect.element(drawer.getByRole("button", { name: "Ajouter après" })).toBeDisabled();
    // In its place, as the drawer's: no dialog opens to refuse what it adds.
    const addAtEnd = screen.getByRole("button", {
      name: "Ajouter une partie à la fin du workflow",
      includeHidden: true,
    });
    await expect.element(addAtEnd).toBeVisible();
    await expect.element(addAtEnd).toBeDisabled();
    await expect.poll(code, SOON).toContain("version: 2");
    // Merged, the condition holds what was typed in it, and why it was refused.
    await expect.element(reference).not.toHaveAttribute("readonly");
    await expect.element(reference).toHaveValue("order.paid");
    await expect.element(refusal).toBeVisible();
    await expect.element(drawer.getByRole("button", { name: "Supprimer" })).toBeEnabled();
    await expect.element(addAtEnd).toBeEnabled();
    expect(code()).toContain('if (input.order_id === "") {');
    expect(formatRequests).toBe(0);
  });

  it("keeps the tabs of a workflow in their place from one tab to the next", async () => {
    const screen = await open(PAY_ORDER);
    const tabs = screen.getByRole("tablist", { name: "Parties du workflow" });
    await expect.element(tabs).toBeVisible();
    // The steps in the pile, its choice of view in the row above the tabs.
    await expect.element(screen.getByRole("group", { name: "Vue du workflow" })).toBeVisible();
    const top = () => tabs.element().getBoundingClientRect().top;
    const first = top();
    for (const name of ["Réglages", "Étapes", "Documentation", "Étapes"]) {
      const tab = screen.getByRole("tab", { name });
      await tab.click();
      await expect.element(tab).toHaveAttribute("aria-selected", "true");
      expect(top(), name).toBe(first);
    }
    // Off the steps, the choice of their view is out of sight, and of the keyboard. It keeps the
    // row's height, not its width: the names beside it are not cut for it.
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await expect
      .element(screen.getByRole("group", { name: "Vue du workflow" }))
      .not.toBeInTheDocument();
    const choice = document.querySelector('[role="group"][aria-label="Vue du workflow"]')!;
    const { width, right } = choice.getBoundingClientRect();
    expect(width).toBeLessThanOrEqual(4);
    const names = screen
      .getByRole("heading", { name: "pay-order.workflow.ts" })
      .element().parentElement!;
    expect(right - names.getBoundingClientRect().right).toBeLessThanOrEqual(8);
    await screen.getByRole("tab", { name: "Étapes" }).click();
    await expect.element(screen.getByRole("group", { name: "Vue du workflow" })).toBeVisible();
  });

  it("keeps some of a workflow's slug and name in sight at the narrowest editor, whole on hover", async () => {
    await browser.viewport(1024, 768);
    onTestFinished(() => browser.viewport(1280, 800));
    const { drafts } = keepDrafts();
    // Started by an event, then by a route.
    for (const [path, text, names] of [
      [PAY_ORDER, PAY, ["pay-order", "Payer une commande"]],
      [CHARGE_ORDER, CHARGE, ["charge-order", "Débiter une commande"]],
    ] as const) {
      // Without a draft, then with one, whose controls take room in the row.
      for (const drafted of [false, true]) {
        if (drafted) drafts.set(path, text);
        const screen = await open(path);
        await expect.element(screen.getByRole("group", { name: "Vue du workflow" })).toBeVisible();
        if (drafted) {
          await expect
            .element(screen.getByRole("button", { name: "Abandonner le brouillon" }))
            .toBeVisible();
        }
        const heading = document.querySelector<HTMLElement>('[data-element="workflow"]')!;
        const row = heading.parentElement!;
        // What has no room is cut there, never drawn under « Vue du workflow » or « Brouillon ».
        expect(getComputedStyle(row).overflowX).toBe("hidden");
        /** How wide `element` is in sight, through every box that clips it in the row. */
        const seen = (element: Element) => {
          let { left, right, top, bottom } = element.getBoundingClientRect();
          for (let box = element.parentElement; box && box !== row.parentElement;) {
            const style = getComputedStyle(box);
            if (style.overflowX !== "visible") {
              const clip = box.getBoundingClientRect();
              left = Math.max(left, clip.left + parseFloat(style.borderLeftWidth));
              right = Math.min(right, clip.right - parseFloat(style.borderRightWidth));
              top = Math.max(top, clip.top + parseFloat(style.borderTopWidth));
              bottom = Math.min(bottom, clip.bottom - parseFloat(style.borderBottomWidth));
            }
            box = box.parentElement;
          }
          return bottom > top ? Math.max(0, right - left) : 0;
        };
        // In the pile, then in the code, whose « Chercher » takes room in the row.
        for (const view of ["pile", "code"]) {
          if (view === "code") {
            await screen.getByRole("button", { name: "Code", exact: true }).click();
            await expect
              .element(screen.getByRole("button", { name: "Chercher dans le fichier" }))
              .toBeVisible();
          }
          // The narrowest editor, then a little wider: the room the row leaves the chip grows.
          for (let width = 1024; width <= 1120; width += 8) {
            await browser.viewport(width, 768);
            const at = `${names[0]}, ${drafted ? "draft" : "no draft"}, ${view}, ${width} px`;
            // Cut, but drawn: a hover gives the rest. The folder gives way first.
            expect(seen(row.firstElementChild!), `${at}: the file`).toBeGreaterThanOrEqual(32);
            for (const title of names) {
              const name = heading.querySelector(`[title="${title}"]`)!;
              expect(seen(name), `${at}: ${title}`).toBeGreaterThanOrEqual(16);
            }
            // The chip is whole, or out of sight: never a sliver of it. Its event keeps three
            // letters at least, or goes, its icon left; its route is never under three letters.
            const chip = heading.querySelector<HTMLElement>('[title^="Lancé par"]')!;
            const { width: whole } = chip.getBoundingClientRect();
            const shown = seen(chip);
            expect(shown < 0.5 || shown > whole - 0.5, `${at}: ${shown} of the chip`).toBe(true);
            if (shown > 0.5) {
              // Its icon, its padding and its border.
              const icon = chip.querySelector("svg");
              if (icon) {
                expect(whole, `${at}: the chip`).toBeGreaterThanOrEqual(
                  icon.getBoundingClientRect().width + 14 - 0.5,
                );
              }
              const words = seen(chip.lastElementChild!);
              if (!icon || words > 0) {
                expect(words, `${at}: ${chip.textContent}`).toBeGreaterThanOrEqual(16);
              }
            }
            // Without a draft, at the narrowest editor, all of it has room.
            if (!drafted && width === 1024) {
              for (const child of heading.children) {
                expect(seen(child), `${at}: ${child.textContent}`).toBeGreaterThanOrEqual(
                  child.getBoundingClientRect().width - 0.5,
                );
              }
            }
          }
          await browser.viewport(1024, 768);
        }
        await screen.unmount();
      }
    }
  });

  it("cuts the folder of a workflow's file before its names, all of them whole while it can", async () => {
    onTestFinished(() => browser.viewport(1280, 800));
    const screen = await open(PAY_ORDER);
    await expect.element(screen.getByRole("group", { name: "Vue du workflow" })).toBeVisible();
    const heading = document.querySelector<HTMLElement>('[data-element="workflow"]')!;
    const file = screen.getByRole("heading", { level: 1, name: "pay-order.workflow.ts" }).element();
    // The folder, in a box of one line that hides what goes to a second.
    const box = file.nextElementSibling!;
    const folder = box.lastElementChild!;
    expect(box.textContent).toBe("apps/api/src/orders/workflows");
    // Its whole path on hover, the folder gone or not.
    expect(file.getAttribute("title")).toBe(PAY_ORDER);
    const letters = (3 * folder.scrollWidth) / folder.textContent!.length;
    const event = heading.querySelector('[title^="Lancé par"] > .truncate')!;
    const names = [
      file,
      heading.querySelector('[title="pay-order"]')!,
      heading.querySelector('[title="Payer une commande"]')!,
      event,
    ];
    const { top } = file.getBoundingClientRect();
    const states = new Set<string>();
    // From a row with no room for it to one with all it needs.
    for (let width = 1180; width <= 1460; width += 4) {
      await browser.viewport(width, 800);
      const at = `${width} px`;
      // The names keep their line, the folder there or not.
      expect(file.getBoundingClientRect().top, at).toBe(top);
      const shown = folder.getBoundingClientRect();
      if (shown.width < 0.5 || shown.top >= box.getBoundingClientRect().bottom - 0.5) {
        states.add("gone");
        continue;
      }
      // In sight, three letters at least: never one alone, which would read as a word.
      expect(shown.width, at).toBeGreaterThanOrEqual(letters - 0.5);
      states.add(folder.scrollWidth > folder.clientWidth ? "cut" : "whole");
      // The folder gives way first: the name of the file, its slug, its name and its event are
      // whole while it is there.
      for (const whole of names) {
        expect(whole.scrollWidth, `${at}: ${whole.textContent}`).toBeLessThanOrEqual(
          whole.clientWidth,
        );
      }
    }
    expect([...states]).toEqual(["gone", "cut", "whole"]);
  });

  it("writes its name, and says nothing when a run that fails undoes, the default", async () => {
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const slug = screen.getByRole("textbox", { name: "Slug" });
    await expect.element(slug).toHaveAttribute("readonly");
    await expect.element(slug).toHaveAccessibleDescription(/^Lecture seule/);
    const name = screen.getByRole("textbox", { name: "Nom" });
    await name.fill("Payer");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain('name: "Payer",');

    const undoes = screen.getByRole("switch", { name: /Défaire ce qui a été fait/ });
    await expect.element(undoes).toBeChecked();
    await undoes.click();
    await expect.poll(() => formats.at(-1), SOON).toContain("rollbackOnFailure: false");
    await expect.element(undoes).not.toBeChecked();
  });

  it("shows the route that calls it read only: the controller of its module serves it, both change in code", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    // Read, not a field: its method as a pill, its path as code (lot 8 of the big test).
    const route = screen.getByRole("group", { name: "Route", exact: true });
    await expect.element(route.getByText("POST", { exact: true })).toBeVisible();
    await expect.element(route.getByText("/charge", { exact: true })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Route" }).query()).toBeNull();
    // Changed on one side only, the route the console names would answer 404: both are named.
    await expect
      .element(route)
      .toHaveAccessibleDescription(
        /se change dans la vue Code, dans ce workflow et dans le contrôleur de son module, qui la sert : changée d'un seul côté, celle que dit la console répondrait 404\./,
      );
    expect(screen.getByRole("combobox", { name: "Méthode" }).query()).toBeNull();
    expect(screen.getByRole("textbox", { name: "Chemin" }).query()).toBeNull();
  });

  it("says a route it does not read in full, and how another start is written", async () => {
    chargeOrder = CHARGE.replace('path: "/charge"', "path: PATH");
    let screen = await open(CHARGE_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const route = screen.getByRole("group", { name: "Route", exact: true });
    await expect.element(route.getByText("POST", { exact: true })).toBeVisible();
    expect(route.element().querySelector("code")).toBeNull();
    await expect.element(route).toHaveAccessibleDescription(/pas lue en entier/);
    await screen.unmount();

    // A kind of start the console does not write (cron, a table…) is no code of its own.
    shipOrder = TEXT.replace('trigger: { type: "manual" }', 'trigger: { type: "cron" }');
    screen = await open();
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const trigger = screen.getByRole("region", { name: "Déclencheur" });
    await expect.poll(() => trigger.query()?.textContent).toContain("Une autre sorte de départ");
    expect(trigger.element().textContent).not.toContain("Écrit en code");
    await screen.unmount();

    // A trigger written in code is no kind the reader reads: the same words say it may be code.
    shipOrder = TEXT.replace(
      '@Workflow({ slug: "ship-order", trigger: { type: "manual" } })',
      'const TRIGGER = { type: "manual" } as const;\n\n@Workflow({ slug: "ship-order", trigger: TRIGGER })',
    );
    screen = await open();
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await expect
      .poll(() => screen.getByRole("region", { name: "Déclencheur" }).query()?.textContent)
      .toContain("ou écrit en code : il se lit dans la vue Code");
  });

  it("leaves a setting written in code to the Code view", async () => {
    payOrder = PAY.replace('slug: "pay-order",', "slug: SLUG,").replace(
      'name: "Payer une commande",',
      "name: NAME,\n  rollbackOnFailure: ROLLBACK,",
    );
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await expect.element(screen.getByText(/^Écrit en code : ROLLBACK\./)).toBeVisible();
    expect(screen.getByRole("switch").query()).toBeNull();
    const name = screen.getByRole("textbox", { name: "Nom" });
    await expect.element(name).toHaveAccessibleDescription(/Écrit en code : NAME/);
    // A slug written in code: no empty field for it.
    expect(screen.getByRole("textbox", { name: "Slug" }).query()).toBeNull();
    await expect
      .element(screen.getByText("Écrit en code : il se lit dans la vue Code."))
      .toBeVisible();
    expect(formatRequests).toBe(0);
    // A name written in code after its colon: its field is empty, and a value typed replaces it.
    await expect.element(name).toHaveValue("");
    await name.fill("Payer");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain('name: "Payer",');
    expect(formats.at(-1)).not.toContain("name: NAME");
  });

  it("leaves the documentation of a defineWorkflow, whose type takes none, to a class", async () => {
    const screen = await open(LEGACY_SYNC);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await expect
      .element(screen.getByText(/s'écrivent dans defineWorkflow\(…\), la forme que suit legacy/))
      .toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "Nom" })).toBeEnabled();
    await screen.getByRole("tab", { name: "Documentation" }).click();
    await expect
      .element(screen.getByText(/^Un workflow écrit avec defineWorkflow\(…\) ne prend pas/))
      .toBeVisible();
    expect(screen.getByRole("textbox", { name: "Source" }).query()).toBeNull();
    expect(screen.getByRole("toolbar", { name: "Mise en forme" }).query()).toBeNull();
  });

  it("is a stop of the keyboard when its documentation only says why it has no source", async () => {
    for (const path of [LEGACY_SYNC, SHIP_ORDER]) {
      // A defineWorkflow, and a documentation written in code.
      shipOrder = TEXT.replace(
        'trigger: { type: "manual" } })',
        `trigger: { type: "manual" }, description: \`Voir \${SLUG}\` })`,
      );
      const screen = await open(path);
      const tab = screen.getByRole("tab", { name: "Documentation" });
      await tab.click();
      (tab.element() as HTMLElement).focus();
      await userEvent.keyboard("{Tab}");
      await expect
        .poll(() => document.activeElement, { timeout: 1000 })
        .toBe(screen.getByRole("tabpanel", { name: "Documentation" }).element());
      await screen.unmount();
    }
  });

  it("keeps the organigramme where it was scrolled when its steps are shown again", async () => {
    // Wider than the pane: an if in each branch of an if, a step in each of theirs.
    const leaf = "await this.charge();";
    const branch = (test: string) =>
      `if (${test}) {\n        ${leaf}\n      } else {\n        ${leaf}\n      }`;
    payOrder = PAY.replace(
      `    ${leaf}\n`,
      `    if (input.amount > 10) {\n      ${branch("input.amount > 100")}\n    } else {\n      ${branch("input.amount > 1")}\n    }\n`,
    );
    setPreferences({ editorView: "organigram" });
    const screen = await renderApp(`/projects/boutique/editor?path=${PAY_ORDER}`, {
      keepPreferences: true,
    });
    const chart = screen.getByRole("group", { name: "Organigramme de pay-order" });
    await expect.element(chart, SOON).toBeVisible();
    const scroller = chart.element().parentElement!;
    await expect.poll(() => scroller.scrollWidth > scroller.clientWidth, SOON).toBe(true);
    // It opens on its middle, once.
    await expect.poll(() => scroller.scrollLeft).toBeGreaterThan(0);
    scroller.scrollLeft = 0;
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await screen.getByRole("tab", { name: "Étapes" }).click();
    await expect.element(chart).toBeVisible();
    await pause(200);
    expect(scroller.scrollLeft).toBe(0);
  });

  it("goes from tab to tab with the arrows of the keyboard", async () => {
    const screen = await open(PAY_ORDER);
    const steps = screen.getByRole("tab", { name: "Étapes" });
    await expect.element(steps).toBeVisible();
    (steps.element() as HTMLElement).focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect
      .poll(() => document.activeElement)
      .toBe(screen.getByRole("tab", { name: "Réglages" }).element());
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByRole("combobox", { name: "Événement" })).toBeVisible();
  });

  it("writes its documentation as it is typed, with a link to an element of the project", async () => {
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Documentation" }).click();
    const source = screen.getByRole("textbox", { name: "Source" });
    await source.click();
    await userEvent.keyboard("# Payer{Enter}{Enter}Voir ");
    await screen.getByRole("button", { name: "Lien" }).click();
    await screen.getByRole("menuitem", { name: /order\.shipped/ }).click();
    // The source keeps the focus, its caret after the link: what is typed next follows it.
    await expect.poll(() => document.activeElement).toBe(source.element());
    await userEvent.keyboard(" ensuite.");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("description: `# Payer\n\nVoir [order.shipped](event:order.shipped) ensuite.`,");
    // The preview draws the element, not an address; its headings come under « Aperçu ».
    await expect.element(screen.getByTitle("Événement order.shipped")).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Payer", level: 3 })).toBeVisible();
    // A route of the branch is offered too.
    await screen.getByRole("button", { name: "Lien" }).click();
    await expect.element(screen.getByRole("menuitem", { name: /POST \/charge/ })).toBeVisible();
    await userEvent.keyboard("{Escape}");
  });

  it("keeps what is typed while what was typed before is written", async () => {
    const release = holdFormat();
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Documentation" }).click();
    const source = screen.getByRole("textbox", { name: "Source" });
    await source.click();
    await userEvent.keyboard("Un");
    // The first write waits for the formatter while more is typed.
    await expect.poll(() => formatRequests, SOON).toBe(1);
    await userEvent.keyboard(" deux");
    release();
    await expect.poll(() => formats.at(-1), SOON).toContain('description: "Un deux",');
    await expect.element(source).toHaveValue("Un deux");
  });

  it("is read only on a protected branch", async () => {
    worker.use(
      getListProjectsMockHandler({
        projects: [
          {
            ...project,
            environments: project.environments.map((environment) =>
              environment.name === "Production"
                ? { ...environment, branch: "main", protected: true }
                : environment,
            ),
          },
        ],
      }),
    );
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await expect.element(screen.getByRole("textbox", { name: "Nom" })).toBeDisabled();
    await expect.element(screen.getByRole("combobox", { name: "Événement" })).toBeDisabled();
    await expect
      .element(screen.getByRole("switch", { name: /Défaire ce qui a été fait/ }))
      .toHaveAttribute("aria-disabled", "true");
    // Said once, above the tabs: not again in the panel.
    expect(screen.getByText("Lecture seule : branche protégée.").elements()).toHaveLength(1);
    await screen.getByRole("tab", { name: "Documentation" }).click();
    await expect
      .element(screen.getByRole("textbox", { name: "Source" }))
      .toHaveAttribute("readonly");
    await expect.element(screen.getByRole("button", { name: "Gras" })).toBeDisabled();
    await expect.element(screen.getByRole("button", { name: "Lien" })).toBeDisabled();
    expect(formatRequests).toBe(0);
  });

  it("keeps its code editor when the code stops being read as a workflow: Ctrl Z takes it back", async () => {
    const screen = await open(PAY_ORDER);
    await screen.getByRole("button", { name: "Code", exact: true }).click();
    const editor = document.querySelector(".cm-editor");
    await userEvent.click(document.querySelector(".cm-content")!);
    await userEvent.keyboard("{Control>}a{/Control}{Backspace}");
    await expect.element(screen.getByRole("tab", { name: "Étapes" })).not.toBeInTheDocument();
    expect(code()).toBe("");

    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.poll(code, SOON).toContain('slug: "pay-order"');
    await expect.element(screen.getByRole("tab", { name: "Étapes" })).toBeVisible();
    expect(document.querySelector(".cm-editor")).toBe(editor);
    expect(editor?.contains(document.activeElement)).toBe(true);
  });

  it("shows where the focus is, on its panels and in its source", async () => {
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await userEvent.keyboard("{Tab}");
    await expect.poll(() => document.activeElement?.getAttribute("role")).toBe("tabpanel");
    expect(getComputedStyle(document.activeElement!).boxShadow).not.toBe("none");

    await screen.getByRole("tab", { name: "Documentation" }).click();
    const source = screen.getByRole("textbox", { name: "Source" });
    await source.click();
    expect(getComputedStyle(source.element().parentElement!).boxShadow).not.toBe("none");
  });

  it("lets the keyboard into the preview of a long documentation, which scrolls", async () => {
    const long = Array.from({ length: 70 }, (_, at) => `Paragraphe ${at + 1}.`).join("\n\n");
    payOrder = PAY.replace(
      'name: "Payer une commande",',
      `name: "Payer une commande",\n  description: \`${long}\`,`,
    );
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Documentation" }).click();
    const preview = screen.getByRole("region", { name: "Aperçu" });
    await expect.element(preview.getByText("Paragraphe 70.")).toBeInTheDocument();
    const column = preview.element() as HTMLElement;
    expect(column.scrollHeight).toBeGreaterThan(column.clientHeight);
    await screen.getByRole("textbox", { name: "Source" }).click();
    await userEvent.keyboard("{Tab}");
    await expect.poll(() => document.activeElement).toBe(column);
    expect(getComputedStyle(column).boxShadow).not.toBe("none");
  });
});

describe("the documentation of a workflow, written as it is typed (V2-workflow-reglages)", () => {
  /** The documentation tab of a workflow, its source, and what the rows of the menu « Lien » say. */
  const documentation = async (path = PAY_ORDER) => {
    const screen = await open(path);
    await screen.getByRole("tab", { name: "Documentation" }).click();
    const rows = () =>
      screen
        .getByRole("menuitem")
        .elements()
        .map((item) => item.textContent);
    return { screen, source: screen.getByRole("textbox", { name: "Source" }), rows };
  };
  /** Enough events in the index for the list of « Lien » to scroll. */
  const longList = () => {
    const many = Array.from({ length: 24 }, (_, at) => ({
      kind: "event",
      path: `apps/api/src/orders/events/extra-${at}.event.ts`,
      at: AT,
      declaredAs: `extra${at}Event`,
      name: `order.extra_${String(at).padStart(2, "0")}`,
      fields: [],
    }));
    worker.use(
      http.get("*/projects/:projectId/repository/index", () => indexOf([...INDEXED, ...many])),
    );
  };

  it("writes once the typing stops, once, and says nothing of it but what goes wrong", async () => {
    const { screen, source } = await documentation();
    await source.click();
    await userEvent.keyboard("abc");
    await pause(300);
    expect(formatRequests).toBe(0);
    await expect.poll(() => formatRequests, SOON).toBe(1);
    await pause(1000);
    expect(formatRequests).toBe(1);
    expect(formats.at(-1)).toContain('description: "abc",');
    // The header says the draft is saved: the panel announces nothing of its own.
    const panel = screen.getByRole("tabpanel", { name: "Documentation" });
    expect(panel.getByRole("status").query()).toBeNull();
  });

  it("draws the text that waits in its empty source as its label, a muted text at 4.5:1", async () => {
    const { source } = await documentation();
    const field = source.element() as HTMLTextAreaElement;
    expect(field.placeholder).toBe("# Ce que fait ce workflow");
    const label = document.querySelector(`label[for="${field.id}"]`)!;
    expect(getComputedStyle(field, "::placeholder").color).toBe(getComputedStyle(label).color);
  });

  it("writes a mark of its bar with what was typed before it, in one write", async () => {
    const { screen, source } = await documentation();
    await source.click();
    await userEvent.keyboard("Payer ");
    await screen.getByRole("button", { name: "Gras" }).click();
    await expect.poll(() => formats.at(-1), SOON).toContain('description: "Payer **gras**",');
    await pause(1000);
    expect(formatRequests).toBe(1);
    // The source keeps the focus, the word to replace chosen.
    expect(document.activeElement).toBe(source.element());
  });

  it("writes a mark of its bar reached with the keyboard with what was typed before it, in one write", async () => {
    const { source } = await documentation();
    await source.click();
    await userEvent.keyboard("Payer ");
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect.poll(() => document.activeElement?.getAttribute("aria-label")).toBe("Titre");
    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(() => document.activeElement?.getAttribute("aria-label")).toBe("Gras");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => formats.at(-1), SOON).toContain('description: "Payer **gras**",');
    await pause(1000);
    expect(formatRequests).toBe(1);
    expect(document.activeElement).toBe(source.element());
  });

  it("goes through its bar with the arrows, one stop of the keyboard, its groups apart", async () => {
    const { screen, source } = await documentation();
    await source.click();
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect.poll(() => document.activeElement?.getAttribute("aria-label")).toBe("Titre");
    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(() => document.activeElement?.getAttribute("aria-label")).toBe("Gras");
    await userEvent.keyboard("{Tab}");
    await expect.poll(() => document.activeElement).toBe(source.element());
    const bar = screen.getByRole("toolbar", { name: "Mise en forme" });
    expect(bar.getByRole("separator").elements()).toHaveLength(3);
  });

  it("chooses the address to type of a link to the web", async () => {
    const { screen, source } = await documentation();
    await source.click();
    await userEvent.keyboard("Voir ");
    await screen.getByRole("button", { name: "Lien" }).click();
    await screen.getByRole("menuitem", { name: "Adresse web…" }).click();
    await expect.poll(() => document.activeElement).toBe(source.element());
    await userEvent.keyboard("https://exemple.fr");
    await expect.element(source).toHaveValue("Voir [texte](https://exemple.fr)");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('description: "Voir [texte](https://exemple.fr)",');
  });

  it("finds an element of the project by its name with the keyboard, and links it", async () => {
    const { screen, source, rows } = await documentation();
    await source.click();
    await userEvent.keyboard("Voir ");
    const lien = screen.getByRole("button", { name: "Lien" });
    const search = screen.getByRole("searchbox", { name: "Chercher un élément du projet" });
    // Opened, it takes what is typed; Échap closes it, the focus back in the source.
    (lien.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => document.activeElement).toBe(search.element());
    await expect.element(screen.getByText("Vers un élément du projet")).toBeVisible();
    await expect.element(search).toHaveAttribute("placeholder", "Chercher un élément");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.activeElement).toBe(source.element());

    (lien.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => document.activeElement).toBe(search.element());
    await userEvent.keyboard("order.sh");
    await expect.poll(rows).toEqual(["order.shipped", "Adresse web…"]);
    // The first row that holds what is typed is the one Entrée puts in.
    await userEvent.keyboard("{Enter}");
    await expect.element(source).toHaveValue("Voir [order.shipped](event:order.shipped)");
    await expect.poll(() => document.activeElement).toBe(source.element());
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('description: "Voir [order.shipped](event:order.shipped)",');
  });

  it("finds an element of the project by what its row says beside its name", async () => {
    const { screen, source, rows } = await documentation();
    await source.click();
    const lien = screen.getByRole("button", { name: "Lien" });
    const search = screen.getByRole("searchbox", { name: "Chercher un élément du projet" });
    // The name of a workflow, beside its slug.
    await lien.click();
    await expect.poll(() => document.activeElement).toBe(search.element());
    await userEvent.keyboard("Débiter");
    await expect.poll(rows).toEqual(["charge-orderDébiter une commande", "Adresse web…"]);
    await userEvent.keyboard("{Enter}");
    await expect.element(source).toHaveValue("[charge-order](workflow:charge-order)");
    // The workflow of a route, beside its method and path.
    await lien.click();
    await expect.poll(() => document.activeElement).toBe(search.element());
    await userEvent.keyboard("charge-order");
    await expect
      .poll(rows)
      .toEqual(["charge-orderDébiter une commande", "POST /chargecharge-order", "Adresse web…"]);
    await userEvent.keyboard("{Escape}");
  });

  it("finds an element by its name or by what its row says, never by the two run together", async () => {
    // A workflow whose slug ends as an event's name starts, its name next: « order P… ».
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            kind: "workflow",
            path: "apps/api/src/orders/workflows/fulfill-order.workflow.ts",
            at: AT,
            slug: "fulfill-order",
            name: "Préparer et expédier une commande",
            version: 1,
            trigger: { type: "manual" },
            emits: [],
            waits: [],
          },
        ]),
      ),
    );
    const { screen, source, rows } = await documentation();
    await source.click();
    await screen.getByRole("button", { name: "Lien" }).click();
    const search = screen.getByRole("searchbox", { name: "Chercher un élément du projet" });
    await expect.poll(() => document.activeElement).toBe(search.element());
    await userEvent.keyboard("order.p");
    await expect.poll(rows).toEqual(["order.paid", "Adresse web…"]);
    await userEvent.keyboard("{Enter}");
    await expect.element(source).toHaveValue("[order.paid](event:order.paid)");
    // A word of its name alone still finds the workflow.
    await screen.getByRole("button", { name: "Lien" }).click();
    await expect.poll(() => document.activeElement).toBe(search.element());
    await userEvent.keyboard("Préparer");
    await expect
      .poll(rows)
      .toEqual(["fulfill-orderPréparer et expédier une commande", "Adresse web…"]);
    await userEvent.keyboard("{Escape}");
  });

  it("keeps « Adresse web… » whatever is searched, the one row Entrée chooses when no element matches", async () => {
    const { screen, source, rows } = await documentation();
    await source.click();
    await userEvent.keyboard("Voir ");
    await screen.getByRole("button", { name: "Lien" }).click();
    const search = screen.getByRole("searchbox", { name: "Chercher un élément du projet" });
    await expect.poll(() => document.activeElement).toBe(search.element());
    await userEvent.keyboard("order");
    await expect.poll(() => rows().at(-1)).toBe("Adresse web…");
    expect(rows().length).toBeGreaterThan(1);
    await userEvent.keyboard("{Control>}a{/Control}zzzz");
    await expect.poll(rows).toEqual(["Adresse web…"]);
    await expect.element(screen.getByText("Aucun élément ne correspond.")).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => document.activeElement).toBe(source.element());
    await expect.element(source).toHaveValue("Voir [texte](https://)");
    await userEvent.keyboard("https://exemple.fr");
    await expect.element(source).toHaveValue("Voir [texte](https://exemple.fr)");
  });

  it("leaves the menu « Lien » with Tab from its search, the focus back in the source", async () => {
    // A scroller Chromium would make a stop of Tab.
    longList();
    const { screen, source } = await documentation();
    await source.click();
    await screen.getByRole("button", { name: "Lien" }).click();
    const search = screen.getByRole("searchbox", { name: "Chercher un élément du projet" });
    await expect.poll(() => document.activeElement).toBe(search.element());
    await expect
      .element(screen.getByRole("menuitem", { name: /order\.extra_23/ }))
      .toBeInTheDocument();
    await userEvent.keyboard("{Tab}");
    await expect.poll(() => document.activeElement).toBe(source.element());
    await expect.poll(() => document.querySelector('[role="menu"]')).toBeNull();
  });

  it("keeps « Adresse web… » in sight under the elements of a long list, and the row the arrows choose above it", async () => {
    longList();
    const { screen, source } = await documentation();
    await source.click();
    await screen.getByRole("button", { name: "Lien" }).click();
    const search = screen.getByRole("searchbox", { name: "Chercher un élément du projet" });
    await expect.poll(() => document.activeElement).toBe(search.element());
    await expect
      .element(screen.getByRole("menuitem", { name: /order\.extra_23/ }))
      .toBeInTheDocument();
    /**
     * The rows drawn at the top and the bottom edge of `row`, a few pixels from its start: `row`
     * when it is drawn whole, else what is drawn over one of its edges.
     */
    const seen = (row: Element) => {
      const at = row.getBoundingClientRect();
      const [top, bottom] = [at.top + 1, at.bottom - 1].map((y) =>
        document.elementFromPoint(at.x + 10, y)?.closest('[role="menuitem"]'),
      );
      return top === row ? bottom : top;
    };
    const web = screen.getByRole("menuitem", { name: "Adresse web…" }).element();
    expect(seen(web)).toBe(web);
    const menu = web.closest('[role="menu"]');
    expect(menu).not.toBeNull();
    // A menu holds its groups and its rows, no other stop of the focus (axe:
    // aria-required-children).
    expect(menu!.querySelectorAll("[tabindex]:not([role])")).toHaveLength(0);
    // Each row the arrows choose is drawn whole, never under « Adresse web… ».
    const rows = screen.getByRole("menuitem").elements();
    const chosen = () => menu!.querySelector("[data-highlighted]");
    const visited = new Set<Element>();
    while (chosen() !== web) {
      const before = chosen();
      await userEvent.keyboard("{ArrowDown}");
      await expect.poll(chosen).not.toBe(before);
      const row = chosen()!;
      await expect.poll(() => seen(row)).toBe(row);
      visited.add(row);
      expect(visited.size).toBeLessThanOrEqual(rows.length);
    }
    expect(visited.size).toBeGreaterThanOrEqual(rows.length - 1);
    await userEvent.keyboard("{Escape}");
  });

  it("does not scroll the list of « Lien » when the arrows choose « Adresse web… », in sight already", async () => {
    longList();
    const { screen, source } = await documentation();
    await source.click();
    await screen.getByRole("button", { name: "Lien" }).click();
    const search = screen.getByRole("searchbox", { name: "Chercher un élément du projet" });
    await expect.poll(() => document.activeElement).toBe(search.element());
    const web = screen.getByRole("menuitem", { name: "Adresse web…" }).element();
    let list = web.parentElement;
    while (list && getComputedStyle(list).overflowY !== "auto") list = list.parentElement;
    expect(list).not.toBeNull();
    const chosen = () => list!.querySelector("[data-highlighted]");
    const first = screen.getByRole("menuitem").elements()[0];
    expect(list!.scrollTop).toBe(0);
    // Up from the search: the last row, « Adresse web… »; down, the first; up again.
    for (const [key, row] of [
      ["{ArrowUp}", web],
      ["{ArrowDown}", first],
      ["{ArrowUp}", web],
    ] as const) {
      await userEvent.keyboard(key);
      await expect.poll(chosen).toBe(row);
      await new Promise(requestAnimationFrame);
      expect(list!.scrollTop, key).toBe(0);
    }
    // Back to the first row from down the list, by Home or past « Adresse web… »: the list
    // scrolls back to its top, the label of the first row's group with it.
    const down = async () => {
      const before = chosen();
      await userEvent.keyboard("{ArrowDown}");
      await expect.poll(chosen).not.toBe(before);
    };
    for (const back of ["{Home}", "{ArrowDown}"]) {
      for (let count = 0; count < 10; count += 1) await down();
      await expect.poll(() => list!.scrollTop, { message: back }).toBeGreaterThan(0);
      if (back === "{ArrowDown}") {
        for (let count = 0; chosen() !== web && count < 40; count += 1) await down();
      }
      await userEvent.keyboard(back);
      await expect.poll(chosen, { message: back }).toBe(first);
      await expect.poll(() => list!.scrollTop, { message: back }).toBe(0);
    }
    // The label of the first group stays in sight.
    const label = list!.querySelector('[role="group"]')!.firstElementChild!;
    expect(label.textContent).toBe("Workflows");
    expect(label.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      list!.getBoundingClientRect().top,
    );
    await userEvent.keyboard("{Escape}");
  });

  it("keeps what the search of « Lien » holds when the focus comes back to it from the menu", async () => {
    const { screen, source, rows } = await documentation();
    await source.click();
    await screen.getByRole("button", { name: "Lien" }).click();
    const search = screen.getByRole("searchbox", { name: "Chercher un élément du projet" });
    await expect.poll(() => document.activeElement).toBe(search.element());
    await userEvent.keyboard("order");
    // After a press on a group's label, or on the heading, what is typed goes in the search,
    // after what it holds. The label of the menu, not the page of the sidebar of that name.
    await screen
      .getByRole("menu", { name: "Lien" })
      .getByText("Événements", { exact: true })
      .click();
    await userEvent.keyboard("x");
    await expect.element(search).toHaveValue("orderx");
    await expect.poll(rows).toEqual(["Adresse web…"]);
    await userEvent.keyboard("{Backspace}");
    await screen.getByText("Vers un élément du projet").click();
    await userEvent.keyboard(".s");
    await expect.element(search).toHaveValue("order.s");
    await userEvent.keyboard("{Escape}");
  });

  it("lets the mouse place the caret and choose the text of the search of « Lien »", async () => {
    const { screen, source } = await documentation();
    await source.click();
    await userEvent.keyboard("x");
    await screen.getByRole("button", { name: "Lien" }).click();
    const search = screen.getByRole("searchbox", { name: "Chercher un élément du projet" });
    await expect.poll(() => document.activeElement).toBe(search.element());
    await userEvent.keyboard("order");
    await userEvent.tripleClick(search);
    await userEvent.keyboard("POST /c");
    await expect.element(search).toHaveValue("POST /c");
    await expect.element(screen.getByRole("menuitem", { name: /POST \/charge/ })).toBeVisible();
    await userEvent.keyboard("{Escape}");
  });

  it("keeps each row of the menu « Lien » within it, its icon whole, and the names whole", async () => {
    // A slug of some length, its name a long hint.
    worker.use(
      http.get("*/projects/:projectId/repository/index", () =>
        indexOf([
          ...INDEXED,
          {
            kind: "workflow",
            path: "apps/api/src/orders/workflows/fulfill-order.workflow.ts",
            at: AT,
            slug: "fulfill-order",
            name: "Préparer et expédier une commande payée",
            version: 1,
            trigger: { type: "manual" },
            emits: [],
            waits: [],
          },
        ]),
      ),
    );
    const { screen, source } = await documentation();
    await source.click();
    await screen.getByRole("button", { name: "Lien" }).click();
    const menu = screen.getByRole("menu");
    await expect.element(menu).toBeVisible();
    await document.fonts.ready;
    // The name keeps its width; its hint gives way.
    const fulfill = screen.getByRole("menuitem", { name: /^fulfill-order/ });
    await expect.element(fulfill).toBeVisible();
    const name = fulfill.element().querySelector(".font-mono")!;
    expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
    // Cut, the hint is whole in its tooltip.
    const hint = fulfill.element().querySelector(".text-right")!;
    expect(hint.scrollWidth).toBeGreaterThan(hint.clientWidth);
    expect(hint.getAttribute("title")).toBe("Préparer et expédier une commande payée");
    // Its search says what it looks for in full.
    const search = screen
      .getByRole("searchbox", { name: "Chercher un élément du projet" })
      .element() as HTMLInputElement;
    const style = getComputedStyle(search);
    const measure = document.createElement("canvas").getContext("2d")!;
    measure.font = style.font;
    expect(measure.measureText(search.placeholder).width).toBeLessThanOrEqual(
      search.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight),
    );
    const list = menu.element();
    expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);
    const icons = [...list.querySelectorAll("[role=menuitem] svg")];
    expect(icons.length).toBeGreaterThan(0);
    for (const icon of icons) {
      expect(icon.getBoundingClientRect().width).toBeGreaterThan(10);
    }
    const long = screen.getByRole("menuitem", { name: /^invoice\.reminded/ });
    await expect.element(long).toBeVisible();
    expect(long.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      list.getBoundingClientRect().right,
    );
    await userEvent.keyboard("{Escape}");
  });

  it("keeps what is typed when its tab is left and taken again while it is written", async () => {
    const release = holdFormat();
    const { screen, source } = await documentation();
    await source.click();
    await userEvent.keyboard("Un");
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await expect.poll(() => formatRequests, SOON).toBe(1);
    await screen.getByRole("tab", { name: "Documentation" }).click();
    await expect.element(source).toHaveValue("Un");
    await source.click();
    await userEvent.keyboard("{Control>}{End}{/Control} deux");
    release();
    await expect.poll(() => formats.at(-1), SOON).toContain('description: "Un deux",');
    await expect.element(source).toHaveValue("Un deux");
  });

  it("writes nothing when it is left as the code says it, ended by a line end", async () => {
    shipOrder = TEXT.replace(
      'trigger: { type: "manual" } })',
      'trigger: { type: "manual" }, description: `\n# Titre\nTexte\n` })',
    );
    const { screen, source } = await documentation(SHIP_ORDER);
    await expect.element(screen.getByRole("heading", { name: "Titre" })).toBeVisible();
    await source.click();
    await screen.getByRole("heading", { name: "Aperçu" }).click();
    await pause(1200);
    expect(formatRequests).toBe(0);
  });

  it("says a documentation written in code, with no empty source for it", async () => {
    shipOrder = TEXT.replace(
      'trigger: { type: "manual" } })',
      `trigger: { type: "manual" }, description: \`Voir \${SLUG}\` })`,
    );
    const { screen } = await documentation(SHIP_ORDER);
    await expect.element(screen.getByText(/^Écrite en code/)).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Source" }).query()).toBeNull();
    expect(screen.getByText("Pas encore de documentation.").query()).toBeNull();
  });

  it("takes back the documentation of a draft given up, even to a text it wrote before", async () => {
    keepDrafts();
    const { screen, source } = await documentation();
    const aside = screen.getByRole("heading", { name: "Aperçu" });
    // Left once as the code says it: nothing to write.
    await source.click();
    await aside.click();
    await source.click();
    await userEvent.keyboard("a");
    await expect.poll(code, SOON).toContain('description: "a",');
    await userEvent.keyboard("{Backspace}");
    await expect.poll(() => formats.length, SOON).toBe(2);
    await expect.poll(code, SOON).not.toContain("description");
    await userEvent.keyboard("b");
    await expect.poll(() => saves.at(-1), SOON).toContain('description: "b",');

    await giveUpDraft(screen);
    await expect.poll(code, SOON).not.toContain("// formatted");
    await expect.element(source).toHaveValue("");
    await expect.element(screen.getByText("Pas encore de documentation.")).toBeVisible();
    // Left again: the text given up is not written back.
    await source.click();
    await aside.click();
    await pause(1000);
    expect(formatRequests).toBe(3);
  });

  it("gives up the draft with what its source wrote on the way to the button", async () => {
    const { drafts, holdDiscards } = keepDrafts();
    const { screen, source } = await documentation();
    await source.click();
    await userEvent.keyboard("a");
    await expect.poll(() => drafts.get(PAY_ORDER), SOON).toContain('description: "a",');
    await userEvent.keyboard("b");
    // The write the blur sends lands before the discard is done.
    const release = holdDiscards();
    await giveUpDraft(screen);
    await expect.poll(code, SOON).toContain('description: "ab",');
    release();

    await expect.poll(code, SOON).not.toContain("description");
    await pause(1200);
    expect(drafts.has(PAY_ORDER)).toBe(false);
    expect(code()).not.toContain("description");
    await expect.element(source).toHaveValue("");
  });

  it("gives up the draft once the write its source sent on the way to the button has landed", async () => {
    const { drafts } = keepDrafts();
    const { screen, source } = await documentation();
    await source.click();
    await userEvent.keyboard("a");
    await expect.poll(() => drafts.get(PAY_ORDER), SOON).toContain('description: "a",');
    // The formatter answers after a discard sent at once would.
    const release = holdFormat();
    await userEvent.keyboard("b");
    await giveUpDraft(screen);
    await pause(400);
    release();
    await expect.poll(code, SOON).not.toContain("description");
    await pause(1200);
    expect(drafts.has(PAY_ORDER)).toBe(false);
    expect(screen.getByText(/Le code a changé pendant la modification/).query()).toBeNull();
    await expect.element(source).toHaveValue("");
  });

  /**
   * « ab » on its way to the formatter, then « abc » given by the blur on the way to « Abandonner
   * le brouillon », queued behind it; the discard held a while, or not.
   */
  const giveUpQueued = async (holding: boolean) => {
    const { drafts, holdDiscards } = keepDrafts();
    const { screen, source } = await documentation();
    await source.click();
    await userEvent.keyboard("a");
    await expect.poll(() => drafts.get(PAY_ORDER), SOON).toContain('description: "a",');
    const release = holdFormat();
    await userEvent.keyboard("b");
    await expect.poll(() => formatRequests, SOON).toBe(2);
    await userEvent.keyboard("c");
    const discard = holding ? holdDiscards() : undefined;
    await giveUpDraft(screen);
    await pause(200);
    release();
    if (discard) {
      await pause(1500);
      discard();
    }
    await expect.poll(code, SOON).not.toContain("description");
    await pause(1200);
    expect(drafts.has(PAY_ORDER)).toBe(false);
    expect(code()).not.toContain("description");
    await expect.element(source).toHaveValue("");
    expect(screen.getByText(/Le code a changé pendant la modification/).query()).toBeNull();
  };

  // oxlint-disable-next-line vitest/expect-expect -- giveUpQueued asserts
  it("gives up the draft once what its source queued behind a write on its way has landed, the discard slow", async () => {
    await giveUpQueued(true);
  });

  // oxlint-disable-next-line vitest/expect-expect -- giveUpQueued asserts
  it("gives up the draft once what its source queued behind a write on its way has landed, the discard quick", async () => {
    await giveUpQueued(false);
  });

  it("gives up the draft with what its source holds, the button reached with the keyboard before the pause ends", async () => {
    const { drafts } = keepDrafts();
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await screen.getByRole("textbox", { name: "Nom" }).fill("Payer");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => drafts.get(PAY_ORDER), SOON).toContain('name: "Payer",');
    await screen.getByRole("tab", { name: "Documentation" }).click();
    const source = screen.getByRole("textbox", { name: "Source" });
    await source.click();
    // Through its bar, the tab, then the button: the field is left on the way.
    await userEvent.keyboard("x{Shift>}{Tab}{Tab}{Tab}{/Shift}");
    expect(document.activeElement?.textContent).toContain("Abandonner le brouillon");
    await userEvent.keyboard("{Enter}");
    await confirmGiveUp(screen);
    await expect.poll(code, SOON).toContain('name: "Payer une commande",');
    await pause(1500);
    expect(drafts.has(PAY_ORDER)).toBe(false);
    expect(code()).not.toContain("description");
    await expect.element(source).toHaveValue("");
    expect(screen.getByText(/Le code change encore/).query()).toBeNull();
    // Left again: what was given up is not written back.
    await source.click();
    await screen.getByRole("heading", { name: "Aperçu" }).click();
    await pause(1200);
    expect(drafts.has(PAY_ORDER)).toBe(false);
  });

  it("merges a draft with what its source holds, « Fusionner » reached with the keyboard before the pause ends", async () => {
    const draft = staleDraft();
    // The write the field sends as it is left lands on the way to the button, or waits for the
    // formatter: the button stays either way, and the merge waits for the write.
    for (const held of [false, true]) {
      draft.stored = PAY;
      draft.stale = true;
      draft.merged.length = 0;
      const { screen, source } = await documentation();
      await source.click();
      const release = held ? holdFormat() : undefined;
      await userEvent.keyboard("x{Shift>}{Tab}{Tab}{Tab}{/Shift}");
      expect(document.activeElement?.textContent, `held: ${held}`).toContain("Fusionner");
      await userEvent.keyboard("{Enter}");
      if (release) {
        await pause(400);
        release();
      }
      await expect.poll(code, SOON).toContain("version: 2");
      await pause(1500);
      expect(code(), `held: ${held}`).toContain('description: "x",');
      expect(draft.stored, `held: ${held}`).toContain("version: 2");
      expect(draft.stored, `held: ${held}`).toContain('description: "x",');
      expect(draft.merged, `held: ${held}`).toHaveLength(1);
      expect(draft.merged[0], `held: ${held}`).toContain('description: "x",');
      await expect.element(source).toHaveValue("x");
      expect(screen.getByText(/Le code change encore/).query()).toBeNull();
      await screen.unmount();
    }
  });

  it("merges a draft with what its source queued behind a write on its way to « Fusionner »", async () => {
    const draft = staleDraft();
    const release = holdFormat();
    const { screen, source } = await documentation();
    await source.click();
    await userEvent.keyboard("a");
    await expect.poll(() => formatRequests, SOON).toBe(1);
    await userEvent.keyboard("b");
    await screen.getByRole("button", { name: "Fusionner" }).click();
    await pause(400);
    release();
    await expect.poll(code, SOON).toContain("version: 2");
    await pause(1500);
    expect(code()).toContain("version: 2");
    expect(code()).toContain('description: "ab",');
    expect(draft.stored).toContain('description: "ab",');
    expect(draft.merged).toHaveLength(1);
    expect(draft.merged[0]).toContain('description: "ab",');
    await expect.element(source).toHaveValue("ab");
  });

  /**
   * « a » on its way to the formatter; then "" given, queued behind it, and « a » given again,
   * which empties the queue: "" is never written. Then « a » lands.
   */
  const dropQueued = async () => {
    const release = holdFormat();
    const { screen, source } = await documentation();
    const aside = screen.getByRole("heading", { name: "Aperçu" });
    await source.click();
    await userEvent.keyboard("a");
    await expect.poll(() => formatRequests, SOON).toBe(1);
    await userEvent.keyboard("{Backspace}");
    await aside.click();
    await source.click();
    await userEvent.keyboard("a");
    await aside.click();
    release();
    await expect.poll(code, SOON).toContain('description: "a",');
    return { screen, source, aside };
  };

  it("takes back the documentation of a draft given up, a text it queued and never wrote", async () => {
    const { drafts } = keepDrafts();
    const { screen, source, aside } = await dropQueued();
    await expect.poll(() => drafts.get(PAY_ORDER), SOON).toContain('description: "a",');
    await giveUpDraft(screen);
    await expect.poll(code, SOON).not.toContain("description");
    await expect.element(source).toHaveValue("");
    // Left again: the text given up is not written back.
    await source.click();
    await aside.click();
    await pause(1200);
    expect(formatRequests).toBe(1);
  });

  it("takes back the documentation Ctrl Z takes back in the code, a text it queued and never wrote", async () => {
    // The code back as read: its draft is given up.
    keepDrafts();
    const { screen, source, aside } = await dropQueued();
    await screen.getByRole("tab", { name: "Étapes" }).click();
    await screen.getByRole("button", { name: "Code", exact: true }).click();
    await userEvent.click(document.querySelector(".cm-content")!);
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.poll(code, SOON).not.toContain("description");
    await screen.getByRole("tab", { name: "Documentation" }).click();
    await expect.element(source).toHaveValue("");
    await source.click();
    await aside.click();
    await pause(1200);
    expect(formatRequests).toBe(1);
  });

  it("writes what is typed in it when the pane goes before the pause ends", async () => {
    const { screen } = await documentation();
    await screen.getByRole("textbox", { name: "Source" }).click();
    await userEvent.keyboard("Perdu");
    await screen.router.navigate({
      to: "/projects/$project/editor",
      params: { project: "boutique" },
      search: { path: REFUND_ORDER },
    });
    await expect
      .element(screen.getByRole("button", { name: /^refund Étape de code/ }), SOON)
      .toBeVisible();
    await expect.poll(() => saves.at(-1), SOON).toContain('description: "Perdu",');
    await expect
      .element(
        screen.getByText("Modification enregistrée dans le brouillon de pay-order.workflow.ts."),
      )
      .toBeInTheDocument();
  });

  it("asks before the browser tab closes while what is typed waits to be written", async () => {
    const { source } = await documentation();
    await source.click();
    await userEvent.keyboard("x");
    const leaving = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    // Before the pause ends: nothing is on its way yet.
    await expect.poll(leaving, { timeout: 300 }).toBe(true);
    await expect.poll(() => saves.at(-1), SOON).toContain('description: "x",');
    await expect.poll(leaving, SOON).toBe(false);
  });
});
