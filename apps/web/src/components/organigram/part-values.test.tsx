import "../../styles.css";
import type { SchemaField, ScopeName, Value, ValueInput } from "@repo/element-index";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import {
  type Answer,
  type Complete,
  type ExpressionItem,
  type Question,
  wordStart,
} from "#src/components/organigram/expression-completion";
import { ValueEditor } from "#src/components/organigram/part-values";
import type { LanguageServerStatus } from "#src/lib/language-server";

const fixed = (text: string): Value => ({ kind: "fixed", fixed: text, code: JSON.stringify(text) });

/** Writes a value: gives why it was refused, or nothing. */
type Commit = () => Promise<string | undefined>;

const editor = (value: Value, onCommit: Commit) => (
  <ValueEditor
    label="Raison"
    value={value}
    names={[]}
    inputFields={[]}
    disabled={false}
    onCommit={onCommit}
  />
);

describe("a value of the drawer", () => {
  it("leaves the focus where it is when the code changes after an Entrée that wrote nothing", async () => {
    const onCommit = vi.fn(async () => undefined);
    const screen = await render(editor(fixed("late"), onCommit));
    const field = screen.getByRole("textbox");
    await field.click();
    // As the code says: nothing to write.
    await userEvent.keyboard("{Enter}");
    expect(onCommit).not.toHaveBeenCalled();
    field.element().blur();
    expect(document.activeElement).toBe(document.body);

    // Changed elsewhere (the Code view, an undo): the focus is not taken into the field.
    await screen.rerender(editor(fixed("early"), onCommit));
    await expect.element(field).toHaveValue("early");
    expect(document.activeElement).toBe(document.body);
  });

  it("leaves the focus where it is when the code changes after a write it refused", async () => {
    const onCommit = vi.fn(async () => "Refusé.");
    const screen = await render(editor(fixed("late"), onCommit));
    const field = screen.getByRole("textbox");
    await field.fill("soon");
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText("Refusé.")).toBeVisible();
    field.element().blur();

    await screen.rerender(editor(fixed("early"), onCommit));
    await expect.element(field).toHaveValue("early");
    expect(document.activeElement).toBe(document.body);
  });
});

describe("a value of a field whose type its schema says (P15)", () => {
  const at = { from: 0, to: 10, line: 1, endLine: 1 };
  const MOMENT: SchemaField = {
    name: "shipped_at",
    type: "text",
    format: "datetime",
    code: "z.iso.datetime()",
    at,
  };
  const REASON: SchemaField = {
    name: "reason",
    type: "enum",
    values: ["carrier", "address"],
    code: 'z.enum(["carrier", "address"])',
    at,
  };
  const DAY: SchemaField = { name: "on", type: "text", format: "date", code: "z.iso.date()", at };
  const typed = (expected: SchemaField, value: Value | undefined, onCommit: Write) => (
    <ValueEditor
      label={expected.name}
      value={value}
      expected={expected}
      names={[]}
      inputFields={[]}
      disabled={false}
      onCommit={onCommit}
    />
  );

  it("shows a moment of the code in its field, and writes the one typed there in UTC, with its seconds", async () => {
    const onCommit = vi.fn<Write>(async () => undefined);
    const screen = await render(typed(MOMENT, fixed("2026-12-08T09:30:00Z"), onCommit));
    await expect
      .element(screen.getByRole("combobox", { name: "shipped_at : son type" }))
      .toHaveValue("datetime");
    const moment = screen.getByRole("textbox", { name: "shipped_at", exact: true });
    await expect.element(moment).toHaveAttribute("type", "datetime-local");
    await expect.element(moment).toHaveValue("2026-12-08T09:30");

    await moment.fill("2026-12-09T18:05");
    await userEvent.keyboard("{Enter}");
    expect(onCommit).toHaveBeenCalledExactlyOnceWith({ fixed: "2026-12-09T18:05:00Z" });

    // Seconds that are not 0 show.
    await screen.rerender(typed(MOMENT, fixed("2026-12-08T09:30:15Z"), onCommit));
    await expect.element(moment).toHaveValue("2026-12-08T09:30:15");
  });

  it("shows each type of its list whole, on a phone too", async () => {
    onTestFinished(() => page.viewport(1280, 800));
    const write = async () => undefined;
    // Wide, the fields write in 14 px; on a phone, in 16 px.
    for (const width of [1280, 375]) {
      await page.viewport(width, 800);
      for (const expected of [REASON, MOMENT, DAY]) {
        const screen = await render(typed(expected, fixed("x"), write));
        const select = screen
          .getByRole("combobox", { name: `${expected.name} : son type` })
          .element() as HTMLSelectElement;
        // What the select keeps for its text: inside its border and its padding, the chevron in
        // the right one. Not from `clientWidth`, which is rounded to a pixel.
        const style = getComputedStyle(select);
        const room =
          select.getBoundingClientRect().width -
          Number.parseFloat(style.borderLeftWidth) -
          Number.parseFloat(style.borderRightWidth) -
          Number.parseFloat(style.paddingLeft) -
          Number.parseFloat(style.paddingRight);
        for (const option of select.options) {
          expect(
            widthIn(select, option.text),
            `« ${option.text} » at ${width} px`,
          ).toBeLessThanOrEqual(room);
        }
        await screen.unmount();
      }
    }
  });

  it("keeps as a text what its control would not show: a value out of the list, another way of writing a day or a moment", async () => {
    const write = async () => undefined;
    for (const [expected, text] of [
      [REASON, "lost"],
      [DAY, "08/12/2026"],
      [MOMENT, "2026-12-08T09:30:00+01:00"],
      [MOMENT, "2026-12-08T09:30:00.500Z"],
    ] as const) {
      const screen = await render(typed(expected, fixed(text), write));
      await expect
        .element(screen.getByRole("combobox", { name: `${expected.name} : son type` }))
        .toHaveValue("text");
      await expect.element(screen.getByRole("textbox", { name: expected.name })).toHaveValue(text);
      await screen.unmount();
    }
  });

  it("opens a reference as a reference, and a list of its type as any value; fixed, a reference shows its field's control", async () => {
    const write = async () => undefined;
    const reference: Value = { kind: "reference", code: "input.reason" };
    const screen = await render(typed(REASON, reference, write));
    await expect
      .element(screen.getByRole("button", { name: "Référence" }))
      .toHaveAttribute("aria-pressed", "true");
    await screen.getByRole("button", { name: "Valeur fixe" }).click();
    await expect
      .element(screen.getByRole("combobox", { name: "reason : son type" }))
      .toHaveValue("enum");
    await expect
      .element(screen.getByRole("combobox", { name: "reason", exact: true }))
      .toHaveValue("");
    await screen.unmount();

    // A list of values of the list: no control of its own, a reference to give.
    const listed = await render(typed({ ...REASON, array: true }, undefined, write));
    await expect
      .element(listed.getByRole("button", { name: "Référence" }))
      .toHaveAttribute("aria-pressed", "true");
    await listed.getByRole("button", { name: "Valeur fixe" }).click();
    await expect
      .poll(() =>
        [
          ...listed
            .getByRole("combobox", { name: "reason : son type" })
            .element()
            .querySelectorAll("option"),
        ].map((option) => option.value),
      )
      .toEqual(["text", "number", "boolean", "null"]);
  });

  it('shows a Date written new Date("…Z") in the field of a moment, and writes the one typed there as a Date', async () => {
    const SHIPPED: SchemaField = { name: "shipped_at", type: "date", code: "z.date()", at };
    const onCommit = vi.fn<Write>(async () => undefined);
    const screen = await render(
      typed(SHIPPED, expression('new Date("2026-12-08T09:30:00Z")'), onCommit),
    );
    await expect
      .element(screen.getByRole("button", { name: "Valeur fixe" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(screen.getByRole("combobox", { name: "shipped_at : son type" }))
      .toHaveValue("moment");
    const moment = screen.getByRole("textbox", { name: "shipped_at", exact: true });
    await expect.element(moment).toHaveAttribute("type", "datetime-local");
    await expect.element(moment).toHaveValue("2026-12-08T09:30");

    await moment.fill("2026-12-09T18:05");
    await userEvent.keyboard("{Enter}");
    expect(onCommit).toHaveBeenCalledExactlyOnceWith({
      expression: 'new Date("2026-12-09T18:05:00Z")',
    });
    await screen.unmount();

    // Another Date is an expression: now, a moment with an offset.
    for (const code of ["new Date()", 'new Date("2026-12-08T09:30:00+01:00")']) {
      const other = await render(typed(SHIPPED, expression(code), onCommit));
      await expect
        .element(other.getByRole("button", { name: "Expression" }))
        .toHaveAttribute("aria-pressed", "true");
      await other.unmount();
    }
    // One still to give opens on the field of a moment.
    const given = await render(typed(SHIPPED, undefined, onCommit));
    await expect
      .element(given.getByRole("combobox", { name: "shipped_at : son type" }))
      .toHaveValue("moment");
  });

  it("starts a fixed value of a field of numbers as a number", async () => {
    const QUANTITY: SchemaField = { name: "quantity", type: "number", code: "z.int()", at };
    const onCommit = vi.fn<Write>(async () => undefined);
    const screen = await render(typed(QUANTITY, undefined, onCommit));
    // No control of its own: a reference to give first.
    await expect
      .element(screen.getByRole("button", { name: "Référence" }))
      .toHaveAttribute("aria-pressed", "true");
    await screen.getByRole("button", { name: "Valeur fixe" }).click();
    await expect
      .element(screen.getByRole("combobox", { name: "quantity : son type" }))
      .toHaveValue("number");
    await screen.getByRole("textbox", { name: "quantity", exact: true }).fill("3");
    await userEvent.keyboard("{Enter}");
    expect(onCommit).toHaveBeenCalledExactlyOnceWith({ fixed: 3 });
  });
});

const expression = (code: string): Value => ({ kind: "expression", code });

/** A question of the field, and what answers it. */
interface Asked {
  question: Question;
  signal: AbortSignal;
  resolve: (answer: Answer) => void;
}

/**
 * TypeScript as the field sees it: each question waits until the test answers it, with the
 * labels given, over the word at its caret.
 */
function typescript() {
  const asked: Asked[] = [];
  const complete: Complete = (question, signal) =>
    new Promise<Answer>((resolve) => {
      asked.push({ question, signal, resolve });
    });
  const answer = (
    labels: readonly string[],
    {
      to = asked.at(-1),
      status = "ready",
    }: { to?: Asked | undefined; status?: LanguageServerStatus } = {},
  ) => {
    if (!to) throw new Error("No question to answer");
    const { typed, caret } = to.question;
    const start = wordStart(typed, caret);
    to.resolve({
      status,
      start,
      items: labels.map((label) => ({
        label,
        insert: label,
        from: start,
        to: caret,
        filter: label,
      })),
      incomplete: false,
    });
  };
  /** Answers the last question with these propositions, their ranges as given. */
  const offer = (items: readonly ExpressionItem[]) => {
    const to = asked.at(-1);
    if (!to) throw new Error("No question to answer");
    const { typed, caret } = to.question;
    to.resolve({
      status: "ready",
      start: wordStart(typed, caret),
      items: [...items],
      incomplete: false,
    });
  };
  return { complete, asked, answer, offer };
}

type Write = (value: ValueInput) => Promise<string | undefined>;

const completing = (
  value: Value,
  complete: Complete | undefined,
  onCommit: Write = async () => undefined,
  disabled = false,
) => (
  <ValueEditor
    label="Condition"
    value={value}
    names={[]}
    inputFields={[]}
    disabled={disabled}
    onCommit={onCommit}
    complete={complete}
  />
);

/** The labels of the propositions shown, in their order. */
const options = () =>
  [...document.querySelectorAll('[role="listbox"] [role="option"]')].map(
    (option) => option.textContent,
  );

/** The proposition the field says is chosen. */
const chosen = (field: Element) => {
  const id = field.getAttribute("aria-activedescendant");
  const option = id === null ? null : document.getElementById(id);
  return option?.getAttribute("aria-selected") === "true" ? option.textContent : undefined;
};

/** What the console's live region says. */
const announced = () =>
  document.querySelector('body > [role="status"][aria-live="polite"]')?.textContent;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("the completion of an expression", () => {
  it("offers what TypeScript proposes as the expression is typed, the focus kept in the field", async () => {
    const ts = typescript();
    const screen = await render(completing(expression(""), ts.complete));
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.fill("inp");
    await expect.poll(() => ts.asked.length).toBe(1);
    expect(ts.asked[0]!.question).toEqual({ typed: "inp", caret: 3 });
    ts.answer(["input", "inputFields"]);

    const list = screen.getByRole("listbox", { name: "Condition : propositions" });
    await expect.element(list).toBeVisible();
    expect(options()).toEqual(["input", "inputFields"]);
    // Nothing chosen: Entrée would write what is typed.
    expect(field.element().getAttribute("aria-activedescendant")).toBeNull();
    expect(list.element().querySelector('[aria-selected="true"]')).toBeNull();
    // Said as CodeMirror says it of its own field, which keeps its role.
    await expect.element(field).toHaveAttribute("aria-autocomplete", "list");
    await expect.element(field).toHaveAttribute("aria-haspopup", "listbox");
    await expect.element(field).toHaveAttribute("aria-controls", list.element().id);
    expect(document.activeElement).toBe(field.element());
  });

  it("inserts the option chosen with the arrows and Entrée without writing it; the next Entrée writes once", async () => {
    const ts = typescript();
    const onCommit = vi.fn<Write>(async () => undefined);
    const screen = await render(completing(expression(""), ts.complete, onCommit));
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.fill("inp");
    await expect.poll(() => ts.asked.length).toBe(1);
    ts.answer(["input", "inputFields", "inputs"]);
    await expect.poll(options).toEqual(["input", "inputFields", "inputs"]);

    // In a loop, both ways.
    const steps: (string | null | undefined)[] = [];
    for (const key of ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp", "ArrowUp"]) {
      await userEvent.keyboard(`{${key}}`);
      steps.push(chosen(field.element()));
    }
    expect(steps).toEqual(["input", "inputFields", "inputs", "input", "inputs", "inputFields"]);
    await userEvent.keyboard("{Enter}");
    await expect.element(field).toHaveValue("inputFields");
    expect(options()).toEqual([]);
    expect(document.activeElement).toBe(field.element());
    expect(onCommit).not.toHaveBeenCalled();

    await userEvent.keyboard("{Enter}");
    await expect.poll(() => onCommit.mock.calls).toEqual([[{ expression: "inputFields" }]]);
    await pause(200);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(ts.asked).toHaveLength(1);
  });

  it("inserts the option clicked, the focus kept, nothing written", async () => {
    const ts = typescript();
    const onCommit = vi.fn<Write>(async () => undefined);
    const screen = await render(completing(expression(""), ts.complete, onCommit));
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.fill("inp");
    await expect.poll(() => ts.asked.length).toBe(1);
    ts.answer(["input", "inputFields"]);
    await screen.getByRole("option", { name: "inputFields" }).click();

    await expect.element(field).toHaveValue("inputFields");
    expect(document.activeElement).toBe(field.element());
    expect(options()).toEqual([]);
    await pause(200);
    expect(onCommit).not.toHaveBeenCalled();
    expect(ts.asked).toHaveLength(1);
  });

  it("takes back an inserted option with Ctrl Z", async () => {
    const ts = typescript();
    const onCommit = vi.fn<Write>(async () => undefined);
    const screen = await render(completing(expression(""), ts.complete, onCommit));
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.fill("inp");
    await expect.poll(() => ts.asked.length).toBe(1);
    ts.answer(["input"]);
    await expect.poll(options).toEqual(["input"]);
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.element(field).toHaveValue("input");

    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.element(field).toHaveValue("inp");
    await pause(200);
    expect(options()).toEqual([]);
    expect(ts.asked).toHaveLength(1);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("closes the list on Échap, puts the value back on the next, and leaves the third to the drawer", async () => {
    // As the drawer listens: an Échap that is not prevented closes it.
    const reached: boolean[] = [];
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") reached.push(event.defaultPrevented);
    };
    window.addEventListener("keydown", onKey);
    onTestFinished(() => window.removeEventListener("keydown", onKey));
    const ts = typescript();
    const onCommit = vi.fn<Write>(async () => undefined);
    const screen = await render(
      completing(expression('input.order_id === ""'), ts.complete, onCommit),
    );
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.fill("inp");
    await expect.poll(() => ts.asked.length).toBe(1);
    ts.answer(["input"]);
    await expect.poll(options).toEqual(["input"]);

    await userEvent.keyboard("{Escape}");
    expect(options()).toEqual([]);
    await expect.element(field).toHaveValue("inp");
    expect(reached).toEqual([true]);
    await userEvent.keyboard("{Escape}");
    await expect.element(field).toHaveValue('input.order_id === ""');
    expect(reached).toEqual([true]);
    await userEvent.keyboard("{Escape}");
    expect(reached).toEqual([true, false]);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("never picks on Tab: the field is left, and writes what is typed", async () => {
    const ts = typescript();
    const onCommit = vi.fn<Write>(async () => undefined);
    const screen = await render(
      <>
        {completing(expression(""), ts.complete, onCommit)}
        <button type="button">Après</button>
      </>,
    );
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.fill("inp");
    await expect.poll(() => ts.asked.length).toBe(1);
    ts.answer(["input"]);
    await expect.poll(options).toEqual(["input"]);
    await userEvent.keyboard("{ArrowDown}");
    expect(chosen(field.element())).toBe("input");

    await userEvent.keyboard("{Tab}");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Après" }).element());
    await expect.element(field).toHaveValue("inp");
    expect(options()).toEqual([]);
    await expect.poll(() => onCommit.mock.calls).toEqual([[{ expression: "inp" }]]);
  });

  it("opens no list when TypeScript offers nothing", async () => {
    const ts = typescript();
    const screen = await render(completing(expression(""), ts.complete));
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.fill("zz");
    await expect.poll(() => ts.asked.length).toBe(1);
    ts.answer([]);
    await pause(200);
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(field.element().getAttribute("aria-haspopup")).toBeNull();

    // Nothing that the word matches either.
    await userEvent.keyboard(" y");
    await expect.poll(() => ts.asked.length).toBe(2);
    ts.answer(["input"]);
    await pause(200);
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(field.element());
  });

  it("filters as the word goes on without asking again, and asks again after a dot", async () => {
    const ts = typescript();
    const screen = await render(completing(expression(""), ts.complete));
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.fill("i");
    await expect.poll(() => ts.asked.length).toBe(1);
    ts.answer(["input", "items", "Math", "parseInt", "isFinite"]);
    // Those that start with the word first, then those that hold it, each in TypeScript's order.
    await expect.poll(options).toEqual(["input", "items", "isFinite", "parseInt"]);
    await userEvent.keyboard("n");
    await expect.poll(options).toEqual(["input", "parseInt", "isFinite"]);
    await userEvent.keyboard("p");
    await expect.poll(options).toEqual(["input"]);
    await pause(300);
    expect(ts.asked).toHaveLength(1);

    await userEvent.keyboard(".");
    await expect.poll(() => ts.asked.length).toBe(2);
    expect(ts.asked[1]!.question).toEqual({ typed: "inp.", caret: 4, trigger: "." });
    expect(options()).toEqual([]);
    // A hundred at most.
    ts.answer(Array.from({ length: 150 }, (_, index) => `field${index}`));
    await expect.poll(() => options().length).toBe(100);
    expect(options()[0]).toBe("field0");
  });

  it("shows no list for an answer typed past, or arriving after the field is left", async () => {
    const ts = typescript();
    const screen = await render(
      <>
        {completing(expression(""), ts.complete)}
        <button type="button">Après</button>
      </>,
    );
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.fill("inp");
    await expect.poll(() => ts.asked.length).toBe(1);
    // A dot: the question of the word is given up.
    await userEvent.keyboard(".");
    await expect.poll(() => ts.asked.length).toBe(2);
    expect(ts.asked[0]!.signal.aborted).toBe(true);
    ts.answer(["input"], { to: ts.asked[0] });
    await pause(200);
    expect(options()).toEqual([]);

    // The caret moved off the place asked about.
    await userEvent.keyboard("{ArrowLeft}");
    ts.answer(["order_id"], { to: ts.asked[1] });
    await pause(200);
    expect(options()).toEqual([]);

    // The field left before the answer.
    await userEvent.keyboard("{End}x");
    await expect.poll(() => ts.asked.length).toBe(3);
    await userEvent.keyboard("{Tab}");
    ts.answer(["xs"], { to: ts.asked[2] });
    await pause(200);
    expect(options()).toEqual([]);
    await field.click();
    await pause(200);
    expect(options()).toEqual([]);
  });

  it("asks nothing in a field read only, nor while it writes", async () => {
    const ts = typescript();
    const screen = await render(completing(expression("input"), ts.complete, undefined, true));
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.click();
    await userEvent.keyboard("{End}.");
    await userEvent.keyboard("{Control>} {/Control}");
    await pause(300);
    expect(ts.asked).toEqual([]);
    expect(field.element().getAttribute("aria-autocomplete")).toBeNull();

    // A question on its way as the field turns read only (a merge starts): no list.
    await screen.rerender(completing(expression("input"), ts.complete));
    await field.fill("inp");
    await expect.poll(() => ts.asked.length).toBe(1);
    await screen.rerender(completing(expression("input"), ts.complete, undefined, true));
    await expect.element(field).toHaveAttribute("readonly");
    ts.answer(["input"]);
    await pause(200);
    expect(options()).toEqual([]);

    // While what is typed is written, read only: the list goes, and nothing is asked.
    let finish = (_why: string | undefined) => {};
    const onCommit = vi.fn<Write>(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    onTestFinished(() => finish(undefined));
    await screen.rerender(completing(expression("input"), ts.complete, onCommit));
    await field.fill("x");
    await expect.poll(() => ts.asked.length).toBe(2);
    ts.answer(["xs"]);
    await expect.poll(options).toEqual(["xs"]);
    await userEvent.keyboard("{Enter}");
    expect(onCommit).toHaveBeenCalledTimes(1);
    await expect.element(field).toHaveAttribute("readonly");
    expect(options()).toEqual([]);
    await userEvent.keyboard("{Control>} {/Control}");
    await pause(300);
    expect(ts.asked).toHaveLength(2);
  });

  it("says on Ctrl Espace why nothing is offered", async () => {
    const ts = typescript();
    const screen = await render(completing(expression("input."), ts.complete));
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.click();
    await userEvent.keyboard("{End}{Control>} {/Control}");
    await expect.poll(() => ts.asked.length).toBe(1);
    // Invoked: the dot before the caret is not sent as typed.
    expect(ts.asked[0]!.question).toEqual({ typed: "input.", caret: 6 });
    expect(ts.asked[0]!.question.trigger).toBeUndefined();
    ts.answer([], { status: "not-installed" });
    await expect
      .poll(announced)
      .toBe("TypeScript attend l'installation de la branche : lancez ses vérifications.");
    expect(options()).toEqual([]);

    await userEvent.keyboard("{Control>} {/Control}");
    await expect.poll(() => ts.asked.length).toBe(2);
    ts.answer([]);
    await expect.poll(announced).toBe("Aucune proposition ici.");
    expect(options()).toEqual([]);
    expect(document.activeElement).toBe(field.element());
  });

  it("writes on Entrée during a question, without waiting for it", async () => {
    const ts = typescript();
    const onCommit = vi.fn<Write>(async () => undefined);
    const screen = await render(completing(expression(""), ts.complete, onCommit));
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.fill("input.amount");
    await expect.poll(() => ts.asked.length).toBe(1);

    await userEvent.keyboard("{Enter}");
    expect(onCommit.mock.calls).toEqual([[{ expression: "input.amount" }]]);
    expect(ts.asked[0]!.signal.aborted).toBe(true);
    ts.answer(["amount"]);
    await pause(200);
    expect(options()).toEqual([]);
  });

  it("opens the list above the field when the room below is short", async () => {
    // The field at the top of an area that scrolls, then at its bottom.
    const room = (top: number, complete: Complete) => (
      <div data-testid="area" style={{ height: 320, overflowY: "auto" }}>
        <div style={{ height: top }} />
        {completing(expression(""), complete)}
      </div>
    );
    const opened = async (top: number) => {
      const ts = typescript();
      const screen = await render(room(top, ts.complete));
      const field = screen.getByRole("textbox", { name: "Condition" });
      await field.fill("i");
      await expect.poll(() => ts.asked.length).toBe(1);
      ts.answer(Array.from({ length: 30 }, (_, index) => `item${index}`));
      await expect.poll(() => options().length).toBe(30);
      const list = screen.getByRole("listbox").element().getBoundingClientRect();
      const box = field.element().getBoundingClientRect();
      const area = screen.getByTestId("area").element().getBoundingClientRect();
      await screen.unmount();
      return { list, box, area };
    };

    const below = await opened(0);
    expect(below.list.top).toBeGreaterThanOrEqual(below.box.bottom);
    const above = await opened(240);
    expect(above.list.bottom).toBeLessThanOrEqual(above.box.top);
    // Within the area: never cut by its top.
    expect(above.list.top).toBeGreaterThanOrEqual(above.area.top);
  });

  it("replaces with the option taken a selection that starts at the caret, by Entrée as by a click", async () => {
    const ts = typescript();
    const screen = await render(completing(expression("input.amount"), ts.complete));
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.click();
    // `amount` selected, as a double click selects it, to swap it for another member.
    (field.element() as HTMLInputElement).setSelectionRange(6, 12);
    await userEvent.keyboard("{Control>} {/Control}");
    await expect.poll(() => ts.asked.length).toBe(1);
    expect(ts.asked[0]!.question).toEqual({ typed: "input.amount", caret: 6 });
    ts.answer(["amount", "order_id"]);
    await expect.poll(options).toEqual(["amount", "order_id"]);
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await expect.element(field).toHaveValue("input.order_id");

    (field.element() as HTMLInputElement).setSelectionRange(6, 14);
    await userEvent.keyboard("{Control>} {/Control}");
    await expect.poll(() => ts.asked.length).toBe(2);
    ts.answer(["amount", "order_id"]);
    await screen.getByRole("option", { name: "amount" }).click();
    await expect.element(field).toHaveValue("input.amount");
    expect(document.activeElement).toBe(field.element());
  });

  it("replaces the range TypeScript gives, or up to the end of a selection when that is further: what follows a selected word stays, when the range already covers the word or a part of it is selected, as after a template literal", async () => {
    const ts = typescript();
    /** Selects `from`-`to` of a condition, asks, and takes the proposition named with ↓ Entrée. */
    const swap = async (
      code: string,
      [from, to]: [number, number],
      items: ExpressionItem[],
      label: string,
    ) => {
      const screen = await render(completing(expression(code), ts.complete));
      const field = screen.getByRole("textbox", { name: "Condition" });
      await field.click();
      (field.element() as HTMLInputElement).setSelectionRange(from, to);
      const count = ts.asked.length;
      await userEvent.keyboard("{Control>} {/Control}");
      await expect.poll(() => ts.asked.length).toBe(count + 1);
      expect(ts.asked.at(-1)!.question).toEqual({ typed: code, caret: from });
      ts.offer(items);
      const labels = items.map((item) => item.label);
      await expect.poll(options).toEqual(labels);
      await userEvent.keyboard(`${"{ArrowDown}".repeat(labels.indexOf(label) + 1)}{Enter}`);
      await expect.poll(options).toEqual([]);
      const value = (field.element() as HTMLInputElement).value;
      await screen.unmount();
      return value;
    };

    // As TypeScript 7 answers after the dot of a name that may be null: the range of the name
    // the word starts is stretched over the word, that of another stops at the dot.
    const delivered = 'delivered.delivered_at === "x"';
    const optional: ExpressionItem[] = [
      { label: "delivered_at", insert: "?.delivered_at", from: 9, to: 22, filter: ".delivered_at" },
      { label: "order_id", insert: "?.order_id", from: 9, to: 10, filter: ".order_id" },
    ];
    expect(await swap(delivered, [10, 22], optional, "delivered_at")).toBe(
      'delivered?.delivered_at === "x"',
    );
    // `deliv` selected.
    expect(await swap(delivered, [10, 15], optional, "delivered_at")).toBe(
      'delivered?.delivered_at === "x"',
    );
    expect(await swap(delivered, [10, 22], optional, "order_id")).toBe(
      'delivered?.order_id === "x"',
    );
    // The literals of a union, over all the template literal holds: its closing backtick stays.
    const literals = ["paid", "pending"].map((label) => ({
      label,
      insert: label,
      from: 18,
      to: 25,
      filter: label,
    }));
    expect(await swap("order.status === `pending`", [18, 25], literals, "paid")).toBe(
      "order.status === `paid`",
    );
  });

  it("closes the list when the caret or the selection moves by a means the list does not take", async () => {
    const ts = typescript();
    const onCommit = vi.fn<Write>(async () => undefined);
    const screen = await render(completing(expression(""), ts.complete, onCommit));
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.fill("input.am");
    await expect.poll(() => ts.asked.length).toBe(1);
    ts.answer(["amount"]);
    await expect.poll(options).toEqual(["amount"]);
    // The caret moved by no key the field sees, as Select all from the context menu moves it; a
    // Mac's Ctrl A puts it at the start (Ctrl E, B, F move it too).
    (field.element() as HTMLInputElement).setSelectionRange(0, 0);
    await expect.poll(options).toEqual([]);

    await userEvent.keyboard("{End}o");
    await expect.poll(() => ts.asked.length).toBe(2);
    ts.answer(["amount"]);
    await expect.poll(options).toEqual(["amount"]);
    // Ctrl A with a proposition chosen: the next Entrée writes what is typed, and takes nothing.
    await userEvent.keyboard("{ArrowDown}{Control>}a{/Control}");
    await expect.poll(options).toEqual([]);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => onCommit.mock.calls).toEqual([[{ expression: "input.amo" }]]);
  });

  it("opens the list on Ctrl Espace in a value the formatter wrapped, held on its lines, and writes nothing for it", async () => {
    const ts = typescript();
    const onCommit = vi.fn<Write>(async () => undefined);
    const screen = await render(
      <>
        {completing(expression("input.a &&\r\n  input.bo"), ts.complete, onCommit)}
        <button type="button">Après</button>
      </>,
    );
    const field = screen.getByRole("textbox", { name: "Condition" });
    // On its lines, as the code has it: a break of a file written on Windows as the field's own.
    await expect.element(field).toHaveValue("input.a &&\n  input.bo");
    await field.click();
    await userEvent.keyboard("{Control>}{End}{/Control}{Control>} {/Control}");
    await expect.poll(() => ts.asked.length).toBe(1);
    expect(ts.asked[0]!.question).toEqual({ typed: "input.a &&\n  input.bo", caret: 21 });
    ts.answer(["box", "boyz"]);
    await expect.poll(options).toEqual(["box", "boyz"]);

    // Untouched, the field left writes nothing: the value is not changed for being shown.
    await userEvent.keyboard("{Escape}{Tab}");
    await pause(200);
    expect(onCommit).not.toHaveBeenCalled();

    // Taken, a proposition goes in what the field holds, on its line.
    await field.click();
    await userEvent.keyboard("{Control>}{End}{/Control}{Control>} {/Control}");
    await expect.poll(() => ts.asked.length).toBe(2);
    ts.answer(["box", "boyz"]);
    await expect.poll(options).toEqual(["box", "boyz"]);
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.element(field).toHaveValue("input.a &&\n  input.box");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => onCommit.mock.calls)
      .toEqual([[{ expression: "input.a &&\n  input.box" }]]);
  });

  it("asks on Alt ` and Alt i on a Mac, where Ctrl Espace changes the input source, and not elsewhere", async () => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    onTestFinished(() => platform.mockRestore());
    const ts = typescript();
    const screen = await render(completing(expression("input."), ts.complete));
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.click();
    await userEvent.keyboard("{End}{Alt>}`{/Alt}");
    await expect.poll(() => ts.asked.length).toBe(1);
    // Invoked: the dot before the caret is not sent as typed.
    expect(ts.asked[0]!.question).toEqual({ typed: "input.", caret: 6 });
    ts.answer(["amount"]);
    await expect.poll(options).toEqual(["amount"]);
    await userEvent.keyboard("{Escape}{Alt>}i{/Alt}");
    await expect.poll(() => ts.asked.length).toBe(2);
    expect(ts.asked[1]!.question).toEqual({ typed: "input.", caret: 6 });

    // Elsewhere, Alt and a key are the browser's.
    platform.mockReturnValue("Win32");
    await userEvent.keyboard("{Alt>}i{/Alt}{Alt>}`{/Alt}");
    await pause(300);
    expect(ts.asked).toHaveLength(2);
    await expect.element(field).toHaveValue("input.");
  });

  it("asks with a single quote typed as its trigger", async () => {
    const ts = typescript();
    const screen = await render(completing(expression(""), ts.complete));
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.fill("input[");
    await userEvent.keyboard("'");
    await expect.poll(() => ts.asked.length).toBe(1);
    expect(ts.asked[0]!.question).toEqual({ typed: "input['", caret: 7, trigger: "'" });
    ts.answer(["order_id"]);
    await expect.poll(options).toEqual(["order_id"]);
  });
});

/** The box that scrolls around an element. */
const scrollerOf = (element: Element) => {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (getComputedStyle(parent).overflowY === "auto") return parent;
  }
  throw new Error("No box scrolls around the element");
};

/** A colour as the browser computes it. */
const colour = (value: string) => {
  const probe = document.createElement("span");
  probe.style.color = value;
  document.body.append(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();
  return computed;
};

/** The piece of text drawn in a group whose text is `text`, alone in its element. */
const drawn = (group: Element, text: string) =>
  [...group.querySelectorAll("span")].find(
    (span) => span.children.length === 0 && span.textContent === text,
  );

/** How wide a text is in the font of a field (whose `font` Chrome may not give as one value). */
const widthIn = (field: Element, text: string) => {
  const measure = document.createElement("canvas").getContext("2d")!;
  const style = getComputedStyle(field);
  measure.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return measure.measureText(text).width;
};

/** An expression of `count` lines, as the formatter wraps a long condition. */
const linesOf = (count: number) =>
  Array.from({ length: count }, (_, index) => `input.a${index}`).join(" &&\n");

describe("the field of an expression (V3-valeur)", () => {
  it("shows the expression in the colours of the code, under its own text typed in transparent", async () => {
    const code = 'input.status === "paid" && input.amount > 100';
    const screen = await render(completing(expression(code), undefined));
    const field = screen.getByRole("textbox", { name: "Condition" });
    const group = screen.getByRole("group", { name: "Condition", exact: true }).element();
    await expect.element(field).toHaveValue(code);
    await expect
      .poll(() => {
        const number = drawn(group, "100");
        return number && getComputedStyle(number).color;
      })
      .toBe(colour("var(--code-number)"));
    expect(getComputedStyle(drawn(group, '"paid"')!).color).toBe(colour("var(--code-string)"));
    // The field's own text is there to be typed, not seen: each character of it lies on the same
    // one in colour.
    expect(getComputedStyle(field.element()).color).toBe("rgba(0, 0, 0, 0)");
    const box = field.element().getBoundingClientRect();
    const layer = drawn(group, "100")!.closest("[aria-hidden]")!.getBoundingClientRect();
    expect(layer.toJSON()).toEqual(box.toJSON());
    const number = drawn(group, "100")!.getBoundingClientRect();
    expect(
      Math.abs(number.left - box.left - widthIn(field.element(), code.slice(0, -3))),
    ).toBeLessThan(1);
  });

  it("grows from one line to eight, then scrolls, its lines as tall as the text size makes them", async () => {
    const screen = await render(completing(expression("input.a0"), undefined));
    const field = screen.getByRole("textbox", { name: "Condition" });
    const height = () => scrollerOf(field.element()).getBoundingClientRect().height;
    await expect.element(field).toHaveValue("input.a0");
    // 1.25rem: 20 px at the largest text size, where the browser's own is 16 px.
    const line = Number.parseFloat(getComputedStyle(field.element()).lineHeight);
    expect(line).toBe(
      1.25 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    expect(height()).toBe(line);

    await screen.rerender(completing(expression(linesOf(3)), undefined));
    await expect.element(field).toHaveValue(linesOf(3));
    expect(height()).toBe(3 * line);

    await screen.rerender(completing(expression(linesOf(12)), undefined));
    await expect.element(field).toHaveValue(linesOf(12));
    expect(height()).toBe(8 * line);
    expect(scrollerOf(field.element()).scrollHeight).toBe(12 * line);
  });

  it("starts a line on Maj Entrée and writes on Entrée, the caret's line in view past eight", async () => {
    const onCommit = vi.fn<Write>(async () => undefined);
    const screen = await render(completing(expression(""), undefined, onCommit));
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.click();
    await userEvent.keyboard("input.a &&{Shift>}{Enter}{/Shift}input.b");
    await expect.element(field).toHaveValue("input.a &&\ninput.b");
    expect(onCommit).not.toHaveBeenCalled();

    // Typed past the eighth line, the box scrolls to the line of the caret, and back to the first.
    for (let line = 0; line < 10; line += 1) {
      await userEvent.keyboard("{Shift>}{Enter}{/Shift}&& x");
    }
    const box = scrollerOf(field.element());
    expect(box.scrollTop).toBeGreaterThan(0);
    expect(box.scrollTop).toBe(box.scrollHeight - box.clientHeight);
    await userEvent.keyboard("{Control>}{Home}{/Control}");
    await expect.poll(() => box.scrollTop).toBe(0);

    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => onCommit.mock.calls)
      .toEqual([[{ expression: `input.a &&\ninput.b${"\n&& x".repeat(10)}` }]]);
  });

  it("opens the list under the word being typed, as it stands on its line", async () => {
    const ts = typescript();
    const screen = await render(
      completing(expression("input.amount > 100 &&\n  input."), ts.complete),
    );
    const field = screen.getByRole("textbox", { name: "Condition" });
    await field.click();
    await userEvent.keyboard("{Control>}{End}{/Control}{Control>} {/Control}");
    await expect.poll(() => ts.asked.length).toBe(1);
    ts.answer(["amount", "status"]);
    await expect.poll(options).toEqual(["amount", "status"]);
    const box = field.element().getBoundingClientRect();
    const list = screen.getByRole("listbox").element().getBoundingClientRect();
    // At the start of the word on the second line, not as far as the whole text on one line.
    expect(Math.abs(list.left - box.left - widthIn(field.element(), "  input."))).toBeLessThan(1);
    expect(list.top).toBeGreaterThanOrEqual(box.bottom);
  });

  it("opens the Code view at the value from « Ouvrir dans le code », for an expression the code has", async () => {
    const onShowCode = vi.fn();
    const shown = (value: Value | undefined, disabled = false) => (
      <ValueEditor
        label="Condition"
        value={value}
        names={[]}
        inputFields={[]}
        disabled={disabled}
        onCommit={async () => undefined}
        onShowCode={onShowCode}
      />
    );
    const screen = await render(shown(expression("input.amount > 100")));
    const group = screen.getByRole("group", { name: "Condition", exact: true });
    const link = group.getByRole("button", { name: "Ouvrir dans le code" });
    await link.click();
    expect(onShowCode).toHaveBeenCalledTimes(1);

    // Read only, the code is still there to read.
    await screen.rerender(shown(expression("input.amount > 100"), true));
    await link.click();
    expect(onShowCode).toHaveBeenCalledTimes(2);

    // A reference has its own field, with no such way.
    await screen.rerender(shown(expression("input.amount > 100")));
    await group.getByRole("button", { name: "Référence" }).click();
    await expect.element(group.getByPlaceholder("Choisir une valeur")).toBeVisible();
    expect(link.query()).toBeNull();

    // A value still to give is nowhere in the code yet.
    await screen.rerender(shown(undefined));
    await group.getByRole("button", { name: "Expression" }).click();
    await expect.element(group.getByRole("textbox")).toBeVisible();
    expect(link.query()).toBeNull();
  });
});

/** The names of a place after a wait and a step, the input taken whole, and one of the file. */
const NAMES: ScopeName[] = [
  { name: "input", origin: "input", whole: true },
  { name: "label", origin: "step" },
  { name: "delivered", origin: "wait" },
  { name: "orderPaidEvent", origin: "module" },
];

const referring = (
  names: readonly ScopeName[],
  complete: Complete | undefined,
  {
    onCommit = async () => undefined,
    disabled = false,
  }: { onCommit?: Write; disabled?: boolean } = {},
) => (
  <ValueEditor
    label="Commande"
    value={{ kind: "reference", code: "input.order_id" }}
    names={names}
    inputFields={["order_id"]}
    disabled={disabled}
    onCommit={onCommit}
    complete={complete}
  />
);

/** The fields question of a name, as the list of references asks it. */
const fieldsOf = (name: string) => ({
  typed: `${name}.`,
  caret: name.length + 1,
  trigger: ".",
  fields: true,
});

describe("the fields of a result in the list of references", () => {
  it("asks TypeScript, at the focus, for the fields of each name but the file's, one name after the other, and lists them under the name", async () => {
    const ts = typescript();
    const screen = await render(referring(NAMES, ts.complete));
    const field = screen.getByRole("combobox");
    await field.click();
    await expect.poll(() => ts.asked.length).toBe(1);
    expect(ts.asked[0]!.question).toEqual(fieldsOf("input"));
    // The next name waits for the answer: the copy holds one question at a time.
    await pause(50);
    expect(ts.asked).toHaveLength(1);
    ts.answer(["amount", "order_id"]);
    await expect.poll(() => ts.asked.length).toBe(2);
    expect(ts.asked[1]!.question).toEqual(fieldsOf("label"));
    ts.answer(["body", "status"]);
    await expect.poll(() => ts.asked.length).toBe(3);
    expect(ts.asked[2]!.question).toEqual(fieldsOf("delivered"));
    // The dot of a result that may be null, replaced.
    ts.offer([{ label: "order_id", insert: "?.order_id", from: 9, to: 10, filter: ".order_id" }]);
    // Not the import.
    await pause(50);
    expect(ts.asked).toHaveLength(3);

    await field.fill("label");
    await expect.poll(options).toEqual(["label", "label.body", "label.status"]);
    await field.fill("deliv");
    await expect.poll(options).toEqual(["delivered", "delivered?.order_id"]);
    // The fields of the input the index knows first, then TypeScript's, once each.
    await field.fill("input");
    await expect.poll(options).toEqual(["input", "input.order_id", "input.amount"]);
    expect(document.activeElement).toBe(field.element());
  });

  it("writes a field picked in the list as a reference", async () => {
    const ts = typescript();
    const onCommit = vi.fn<Write>(async () => undefined);
    const screen = await render(referring(NAMES.slice(2), ts.complete, { onCommit }));
    const field = screen.getByRole("combobox");
    await field.click();
    await expect.poll(() => ts.asked.length).toBe(1);
    ts.offer([{ label: "order_id", insert: "?.order_id", from: 9, to: 10, filter: ".order_id" }]);
    await field.fill("deliv");
    await screen.getByRole("option", { name: "delivered?.order_id" }).click();
    await expect.poll(() => onCommit.mock.calls).toEqual([[{ reference: "delivered?.order_id" }]]);
  });

  it("asks nothing more while TypeScript is not ready, lists the names alone, and asks again at the next focus", async () => {
    const ts = typescript();
    const screen = await render(referring(NAMES, ts.complete));
    const field = screen.getByRole("combobox");
    await field.click();
    await expect.poll(() => ts.asked.length).toBe(1);
    ts.answer([], { status: "connecting" });
    await pause(50);
    expect(ts.asked).toHaveLength(1);
    await field.fill("label");
    await expect.poll(options).toEqual(["label"]);
    // With the fields of the input the index knows.
    await field.fill("input");
    await expect.poll(options).toEqual(["input", "input.order_id"]);

    field.element().blur();
    await field.click();
    await expect.poll(() => ts.asked.length).toBe(2);
    expect(ts.asked[1]!.question).toEqual(fieldsOf("input"));
  });

  it("gives up the question in flight when the focus leaves, and asks at the next focus only the names it does not know", async () => {
    const ts = typescript();
    const screen = await render(referring(NAMES, ts.complete));
    const field = screen.getByRole("combobox");
    await field.click();
    await expect.poll(() => ts.asked.length).toBe(1);
    ts.answer(["amount", "order_id"]);
    await expect.poll(() => ts.asked.length).toBe(2);
    field.element().blur();
    expect(ts.asked[1]!.signal.aborted).toBe(true);
    await pause(50);
    expect(ts.asked).toHaveLength(2);

    await field.click();
    await expect.poll(() => ts.asked.length).toBe(3);
    expect(ts.asked[2]!.question).toEqual(fieldsOf("label"));
    ts.answer(["status"]);
    await expect.poll(() => ts.asked.length).toBe(4);
    ts.answer([]);
    await field.fill("a");
    await expect.poll(options).toContain("label.status");

    // Everything known for these names: nothing is asked again.
    field.element().blur();
    await field.click();
    await pause(50);
    expect(ts.asked).toHaveLength(4);
  });

  it("forgets the fields it knows when the code is read again, and asks them again at the focus", async () => {
    const ts = typescript();
    const screen = await render(referring(NAMES.slice(1, 2), ts.complete));
    const field = screen.getByRole("combobox");
    await field.click();
    await expect.poll(() => ts.asked.length).toBe(1);
    ts.answer(["status"]);
    await field.fill("label");
    await expect.poll(options).toEqual(["label", "label.status"]);
    field.element().blur();

    // The same names, read again from another text.
    await screen.rerender(referring([{ name: "label", origin: "step" }], ts.complete));
    await field.fill("label");
    await expect.poll(options).toEqual(["label"]);
    await expect.poll(() => ts.asked.length).toBe(2);
    expect(ts.asked[1]!.question).toEqual(fieldsOf("label"));
  });

  it("asks nothing in a value read only", async () => {
    const ts = typescript();
    const screen = await render(referring(NAMES, ts.complete, { disabled: true }));
    await screen.getByRole("combobox").click();
    await pause(50);
    expect(ts.asked).toHaveLength(0);
  });
});
