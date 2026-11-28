// The drawer of a part writes its settings in the code (ADR 0019, revised 2026-11-25): the writer
// changes the text where the part is, the API formats the file as its project does, and the
// editor takes it as typing: the views read it again, the draft is saved, Ctrl Z takes it back.
import "./styles.css";
import * as elementIndex from "@repo/element-index";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { getListProjectsMockHandler } from "#src/api/generated/api.msw";
import type { Repository } from "#src/api/generated/api.schemas";
import {
  carry,
  moveEdit,
  throughChanges,
  throughFormat,
  throughText,
} from "#src/components/organigram/use-visual-edits";
import { setPreferences } from "#src/lib/preferences";
import { linkedRepository, project } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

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

/** The text of WATCH_ORDER the API serves. */
let watchOrder = WATCH;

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
          problem: "invalid",
          message: "Ce code ne se formate pas : Unexpected token.",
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
  http.get("*/projects/:projectId/repository/index", () =>
    HttpResponse.json({
      branch: "main",
      head: HEAD,
      truncated: false,
      problems: [],
      elements: [
        {
          kind: "event",
          path: "apps/api/src/orders/events/order-shipped.event.ts",
          at: { from: 0, to: 10, line: 1, endLine: 1 },
          declaredAs: "orderShippedEvent",
          name: "order.shipped",
          fields: ["order_id"],
        },
        {
          kind: "event",
          path: "packages/billing/src/events/invoice-sent.event.ts",
          at: { from: 0, to: 10, line: 1, endLine: 1 },
          declaredAs: "invoiceSentEvent",
          name: "invoice.sent",
          fields: [],
        },
        {
          kind: "event",
          path: "apps/api/src/orders/events/order-paid.event.ts",
          at: { from: 0, to: 10, line: 1, endLine: 1 },
          declaredAs: "orderPaidEvent",
          name: "order.paid",
          fields: ["order_id", "amount"],
        },
        {
          kind: "workflow",
          path: CHARGE_ORDER,
          at: { from: 0, to: 10, line: 1, endLine: 1 },
          slug: "charge-order",
          name: "Débiter une commande",
          version: 1,
          trigger: { type: "http", method: "POST", path: "/charge" },
          emits: [],
          waits: [],
        },
      ],
    }),
  ),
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
      path === REFUND_ORDER
        ? REFUND
        : path === WATCH_ORDER
          ? watchOrder
          : path === PAY_ORDER
            ? PAY
            : path === CHARGE_ORDER
              ? CHARGE
              : shipOrder;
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

/** The editor at a workflow, in the pile. */
const open = (path = SHIP_ORDER) => {
  setPreferences({ editorView: "pile" });
  return renderApp(`/projects/boutique/editor?path=${path}`, { keepPreferences: true });
};

/** As long as an edit may take under load: the writer, the formatter, the reading again. */
const SOON = { timeout: 5000 };

/** The text of the editor of code, behind the views. */
const code = () =>
  [...document.querySelectorAll(".cm-content .cm-line")].map((line) => line.textContent).join("\n");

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
    expect(screen.getByRole("complementary").getByRole("status").query()).toBeNull();
  });

  it("writes the change as written when the file does not format, and says why", async () => {
    formatter = "invalid";
    const screen = await open();
    await screen.getByRole("button", { name: /^cool_down Dormir/ }).click();
    const drawer = screen.getByRole("complementary", { name: "cool_down · Dormir" });
    await drawer.getByRole("textbox", { name: "Durée" }).fill("30m");
    await userEvent.keyboard("{Enter}");

    await expect.poll(code, SOON).toContain('await sleep("30m", { key: "cool_down" });');
    expect(code()).not.toContain("// formatted");
    await expect
      .element(drawer.getByRole("status"), SOON)
      .toHaveTextContent("Écrit sans mise en forme. Ce code ne se formate pas : Unexpected token.");
    expect(drawer.getByRole("alert").query()).toBeNull();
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

  it("adds a part after another, and first in a part of a block", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter une partie" });
    await expect.element(dialog.getByText("Après label.")).toBeVisible();
    await dialog.getByRole("combobox", { name: "Sorte" }).selectOptions("Dormir");
    await dialog.getByRole("textbox", { name: "Clé" }).fill("pause");
    await dialog.getByRole("textbox", { name: "Durée" }).fill("5m");
    await dialog.getByRole("button", { name: "Ajouter" }).click();

    await expect.element(dialog, SOON).not.toBeInTheDocument();
    await expect
      .poll(code, SOON)
      .toContain('await this.label();\n        await sleep("5m", { key: "pause" });');
    await expect
      .element(screen.getByRole("button", { name: /^pause Dormir 5m$/ }), SOON)
      .toBeVisible();

    await screen.getByRole("button", { name: /^Essayer/ }).click();
    await screen.getByRole("button", { name: "Dans Toujours" }).click();
    await screen.getByRole("textbox", { name: "Nom de la méthode" }).fill("report");
    await screen.getByRole("button", { name: "Ajouter" }).click();
    await expect.poll(code, SOON).toContain("} finally {\n        await this.report();\n      }");
    expect(code()).toContain("@Step()\n  async report() {}");
  });

  it("adds at the end an emission of an event of its application, imported", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: "Ajouter une partie" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter une partie" });
    await dialog.getByRole("combobox", { name: "Sorte" }).selectOptions("Émettre un événement");
    // Only the events of its application: one of a shared package is not offered yet.
    await expect
      .poll(() => dialog.getByRole("combobox", { name: "Événement" }).element().textContent, SOON)
      .toContain("order.shipped");
    expect(dialog.getByRole("option", { name: "invoice.sent" }).query()).toBeNull();
    await dialog.getByRole("combobox", { name: "Événement" }).selectOptions("order.shipped");
    await dialog.getByRole("button", { name: "Ajouter" }).click();

    await expect.poll(code, SOON).toContain("await emit(orderShippedEvent, {});\n  }");
    expect(code()).toContain(
      'import { orderShippedEvent } from "#src/orders/events/order-shipped.event";',
    );
  });

  it("adds at the end of a workflow that answers before what it returns", async () => {
    const screen = await open(REFUND_ORDER);
    await screen.getByRole("button", { name: "Ajouter une partie" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter une partie" });
    await dialog.getByRole("textbox", { name: "Nom de la méthode" }).fill("archive");
    await dialog.getByRole("button", { name: "Ajouter" }).click();

    await expect
      .poll(code, SOON)
      .toContain("    }\n    await this.archive();\n    return { refunded: true };");
  });

  it("says in the dialog why a part cannot be added", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter une partie" });
    await dialog.getByRole("textbox", { name: "Nom de la méthode" }).fill("label");
    await dialog.getByRole("button", { name: "Ajouter" }).click();
    await expect
      .element(dialog.getByRole("alert"), SOON)
      .toHaveTextContent("La classe a déjà une méthode label.");
  });

  it("ties the key a part needs to its field", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: "Ajouter une partie" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter une partie" });
    await dialog.getByRole("combobox", { name: "Sorte" }).selectOptions("Dormir");
    await dialog.getByRole("button", { name: "Ajouter" }).click();
    const key = dialog.getByRole("textbox", { name: "Clé" });
    await expect.element(key).toHaveAttribute("aria-invalid", "true");
    await expect
      .element(key)
      .toHaveAccessibleDescription(
        "Son nom dans le journal. Donnez-lui une clé : son nom dans le journal.",
      );
  });

  it("says why when the writer fails, and the dialog still closes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(elementIndex.editWorkflow).mockImplementationOnce(() => {
      throw new Error("A bug of the writer");
    });
    const screen = await open();
    await screen.getByRole("button", { name: "Ajouter une partie" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter une partie" });
    await dialog.getByRole("textbox", { name: "Nom de la méthode" }).fill("report");
    await dialog.getByRole("button", { name: "Ajouter" }).click();
    await expect
      .element(dialog.getByRole("alert"), SOON)
      .toHaveTextContent("Cette modification n'a pas pu s'écrire : faites-la dans la vue Code.");
    await dialog.getByRole("button", { name: "Annuler" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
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

    // A new part takes the old name: the drawer stays on the renamed one.
    await drawer.getByRole("button", { name: "Ajouter après" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter une partie" });
    await dialog.getByRole("textbox", { name: "Nom de la méthode" }).fill("label");
    await dialog.getByRole("button", { name: "Ajouter" }).click();
    await expect.poll(code, SOON).toContain("await this.print();\n        await this.label();");
    await expect
      .element(screen.getByRole("button", { name: /^label Étape de code/ }), SOON)
      .toBeVisible();
    await expect.element(drawer).toBeVisible();
  });

  it("adds a part once the rename the click left lands, where the dialog says", async () => {
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    await screen.getByRole("textbox", { name: "Identifiant" }).fill("printed_label");
    // The click leaves the field, which renames the step: the end button waits for it.
    await screen.getByRole("button", { name: "Ajouter une partie" }).click();
    const dialog = screen.getByRole("dialog", { name: "Ajouter une partie" });
    await dialog.getByRole("combobox", { name: "Sorte" }).selectOptions("Dormir");
    await dialog.getByRole("textbox", { name: "Clé" }).fill("pause");
    await dialog.getByRole("button", { name: "Ajouter" }).click();

    await expect.element(dialog, SOON).not.toBeInTheDocument();
    await expect.poll(code, SOON).toContain('await sleep("1h", { key: "pause" });\n  }');
    expect(code()).toContain("await this.printed_label();");
  });

  it("adds after a part the click that opened the dialog renamed", async () => {
    const release = holdFormat();
    const screen = await open();
    await screen.getByRole("button", { name: /^label Appel HTTP/ }).click();
    await screen.getByRole("textbox", { name: "Identifiant" }).fill("print");
    // The click leaves the field, which renames the step: the dialog opens on it as `label`.
    await screen.getByRole("button", { name: "Ajouter après" }).click();
    await expect.poll(() => formatRequests, SOON).toBe(1);
    const dialog = screen.getByRole("dialog", { name: "Ajouter une partie" });
    await dialog.getByRole("combobox", { name: "Sorte" }).selectOptions("Dormir");
    await dialog.getByRole("textbox", { name: "Clé" }).fill("pause");
    await dialog.getByRole("textbox", { name: "Durée" }).fill("5m");
    release();
    await expect.poll(code, SOON).toContain("await this.print();");
    await expect.element(dialog.getByRole("button", { name: "Ajouter" }), SOON).not.toBeDisabled();
    await dialog.getByRole("button", { name: "Ajouter" }).click();

    await expect.element(dialog, SOON).not.toBeInTheDocument();
    await expect
      .poll(code, SOON)
      .toContain('await this.print();\n        await sleep("5m", { key: "pause" });');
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
    expect(screen.getByRole("button", { name: "Ajouter une partie" }).query()).toBeNull();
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
});

describe("the drawer writes the values of a part (V3-valeur)", () => {
  /** The emission of SHIP_ORDER, its drawer open: its field order_id is input.order_id. */
  const emission = async () => {
    const screen = await open();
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
    await expect.element(screen.getByText("Entrée", { exact: true })).toBeVisible();
    await option.click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('await emit("shipping.failed", { order_id: input });');
    expect(formats).toHaveLength(1);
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

    // The method label() takes nothing: run's input is not there.
    await address.getByRole("button", { name: "Référence" }).click();
    await address.getByRole("combobox").fill("input.order_id");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(drawer.getByText("L'adresse : input n'est pas un nom connu à cet endroit."), SOON)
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

describe("the settings and the documentation of a workflow (V2-workflow-reglages)", () => {
  it("starts it with another event of its application: the trigger, its input and its import follow", async () => {
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    const event = screen.getByRole("combobox", { name: "Événement" });
    await expect.element(event).toHaveValue("order.paid");
    // Its input is the event's: read only here, its fields listed.
    const fields = screen.getByRole("list", { name: "Champs de l'entrée" });
    await expect.poll(() => fields.element().textContent, SOON).toBe("order_idamount");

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
  });

  it("writes its name, and says nothing when a run that fails undoes, the default", async () => {
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await expect.element(screen.getByRole("textbox", { name: "Slug" })).toHaveAttribute("readonly");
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

  it("writes the method and the path of the route that calls it", async () => {
    const screen = await open(CHARGE_ORDER);
    await screen.getByRole("tab", { name: "Réglages" }).click();
    await screen.getByRole("combobox", { name: "Méthode" }).selectOptions("PUT");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('route: { method: "PUT", path: "/charge" },');
    const path = screen.getByRole("textbox", { name: "Chemin" });
    await path.fill("charge");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByText("Un chemin commence par / et n'a pas d'espace : /orders/:id."))
      .toBeVisible();
    await path.fill("/orders/:id/charge");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain('route: { method: "PUT", path: "/orders/:id/charge" },');
  });

  it("writes its documentation as it is typed, with a link to an element of the project", async () => {
    const screen = await open(PAY_ORDER);
    await screen.getByRole("tab", { name: "Documentation" }).click();
    const source = screen.getByRole("textbox", { name: "Source" });
    await source.click();
    await userEvent.keyboard("# Payer{Enter}{Enter}Voir ");
    await screen.getByRole("button", { name: "Lien" }).click();
    await screen.getByRole("menuitem", { name: /order\.shipped/ }).click();
    await expect
      .poll(() => formats.at(-1), SOON)
      .toContain("description: `# Payer\n\nVoir [order.shipped](event:order.shipped)`,");
    // The preview draws the element, not an address.
    await expect.element(screen.getByTitle("Événement order.shipped")).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Payer" })).toBeVisible();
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
    await expect
      .element(screen.getByRole("switch", { name: /Défaire ce qui a été fait/ }))
      .toHaveAttribute("aria-disabled", "true");
    await screen.getByRole("tab", { name: "Documentation" }).click();
    await expect
      .element(screen.getByRole("textbox", { name: "Source" }))
      .toHaveAttribute("readonly");
    await expect.element(screen.getByRole("button", { name: "Gras" })).toBeDisabled();
  });
});
