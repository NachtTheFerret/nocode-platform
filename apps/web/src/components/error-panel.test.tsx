// An error of the journal: text a project sends, which anyone may have written into (the input of
// a run, the body of an answer). Read in linear time, bounded, and as itself whatever its type.
import "../styles.css";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { ErrorPanel, FRAME_LIMIT, parseStack, STACK_LIMIT } from "#src/components/error-panel";

const frame = (fn: string, file: string) => `    at ${fn} (${file})`;

describe("the reading of a stack", () => {
  it("is frame by frame, each with whose code it is", () => {
    const { head, frames } = parseStack(
      [
        "Error: answered 503",
        "    at label (/app/apps/api/src/orders/workflows/fulfill-order.ts:48:13)",
        "    at async runStep (/app/packages/workflow/src/runner.ts:168:7)",
        "    at /app/node_modules/.pnpm/pg@8/node_modules/pg/lib/client.js:10:2",
        "    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)",
        "    at main (/app/dist/main.js:1:2000)",
      ].join("\n"),
    );

    expect(head).toBe("Error: answered 503");
    expect(frames.map((frame) => [frame.fn, frame.line, frame.owner])).toEqual([
      ["label", 48, "app"],
      ["runStep", 168, "engine"],
      [null, 10, "dependency"],
      ["process.processTicksAndRejections", 105, "node"],
      ["main", 1, "bundle"],
    ]);
  });

  it("keeps a message of several lines whole, and has no frame when it has none", () => {
    expect(parseStack("TypeError: a\nb")).toEqual({
      head: "TypeError: a\nb",
      frames: [],
      cut: false,
    });
  });

  it("reads the frames V8 writes, a path with parentheses in it included", () => {
    const { frames } = parseStack(
      [
        "Error: boom",
        frame("label", "/app/apps/api/src/orders/workflows/fulfill-order.ts:48:13"),
        "    at async runStep (/app/packages/workflow/src/runner.ts:168:7)",
        "    at /app/node_modules/pg/lib/client.js:526:17",
        frame("main", "C:\\Program Files (x86)\\app\\dist\\main.js:1:200"),
        "    at new Promise (<anonymous>)",
        "    at Array.map (native)",
      ].join("\n"),
    );

    expect(
      frames.map(({ fn, file, line, column, owner }) => [fn, file, line, column, owner]),
    ).toEqual([
      ["label", "/app/apps/api/src/orders/workflows/fulfill-order.ts", 48, 13, "app"],
      ["runStep", "/app/packages/workflow/src/runner.ts", 168, 7, "engine"],
      [null, "/app/node_modules/pg/lib/client.js", 526, 17, "dependency"],
      ["main", "C:\\Program Files (x86)\\app\\dist\\main.js", 1, 200, "bundle"],
      ["new Promise (<anonymous>)", null, null, null, "node"],
      ["Array.map (native)", null, null, null, "node"],
    ]);
  });

  it("takes linear time on a line made to make an expression backtrack", () => {
    // A message the engine keeps whole in the stack, which looks like a frame: « at x ( ( ( … ».
    const stack = `Error: boom\n    at x ${" (".repeat(30_000)}`;
    const started = performance.now();

    const { frames } = parseStack(stack);

    expect(performance.now() - started).toBeLessThan(50);
    expect(frames).toHaveLength(1);
  });

  it("reads no more of a stack than its first 64 000 characters", () => {
    const line = `${frame("f", "/app/a.ts:1:1")}\n`;
    const { frames, cut } = parseStack(`Error\n${line.repeat(100_000)}`);

    expect(cut).toBe(true);
    expect(frames.length).toBeLessThanOrEqual(Math.ceil(STACK_LIMIT / line.length));
  });
});

describe("an error panel", () => {
  it("draws a few hundred frames at most, and says how many more the raw stack has", async () => {
    const stack = [
      "Error: boom",
      ...Array.from({ length: 1000 }, () => frame("f", "/app/a.ts:1:1")),
    ];
    const screen = await render(
      <ErrorPanel error={{ name: "Error", message: "boom", stack: stack.join("\n") }} />,
    );

    await expect
      .element(
        screen.getByText(
          `… et ${(1000 - FRAME_LIMIT).toLocaleString("fr-FR")} autres cadres : copiez la pile brute pour les lire.`,
        ),
      )
      .toBeVisible();
    expect(screen.container.querySelectorAll("li").length).toBe(FRAME_LIMIT + 1);
  });

  it("reads its stack once per error, not on each render of a page that moves", async () => {
    let read = 0;
    const error = {
      name: "Error",
      message: "boom",
      get stack() {
        read += 1;
        return `Error: boom\n${frame("label", "/app/a.ts:1:1")}`;
      },
    };
    const screen = await render(<ErrorPanel error={error} />);
    await expect.element(screen.getByText("label")).toBeVisible();

    await screen.rerender(<ErrorPanel error={error} title="Erreur du run" />);

    expect(read).toBe(1);
  });

  it("reads an error that is a string as its message, not as a field per character", async () => {
    const screen = await render(<ErrorPanel error="boom" title="Son erreur" />);

    await expect
      .element(screen.getByText("boom", { exact: false }))
      .toHaveTextContent("Error : boom");
    expect(screen.getByText("Tous les champs de l'erreur").query()).toBeNull();
  });

  it("reads an array as its message too", async () => {
    const screen = await render(<ErrorPanel error={["a", "b"]} />);

    await expect.element(screen.getByText('["a","b"]', { exact: false })).toBeVisible();
    expect(screen.getByText("Tous les champs de l'erreur").query()).toBeNull();
  });

  it("wraps the place of a frame in a narrow panel instead of cutting its line number", async () => {
    const file = "/app/apps/api/src/orders/workflows/fulfill-order-with-a-long-name.ts";
    const screen = await render(
      <div style={{ width: 300 }}>
        <ErrorPanel
          error={{
            name: "Error",
            message: "boom",
            stack: `Error: boom\n${frame("label", `${file}:48:13`)}`,
          }}
        />
      </div>,
    );
    const place = screen.getByTitle(`${file}:48:13`).element();

    expect(place.textContent).toBe(`${file}:48:13`);
    // Whole, on lines of its own under the function: no part of its text past its box.
    const text = document.createRange();
    text.selectNodeContents(place);
    const ends = [...text.getClientRects()].map((rect) => rect.right);
    expect(Math.max(...ends)).toBeLessThanOrEqual(place.getBoundingClientRect().right + 1);
    expect(place.getBoundingClientRect().right).toBeLessThanOrEqual(300);
  });

  it("cuts only the path of a frame in a wide panel, on one line: its line and column stay", async () => {
    const file = `/app/apps/api/src/${"deep/".repeat(30)}fulfill-order.ts`;
    const screen = await render(
      <div style={{ width: 600 }}>
        <ErrorPanel
          error={{
            name: "Error",
            message: "boom",
            stack: `Error: boom\n${frame("label", `${file}:48:13`)}`,
          }}
        />
      </div>,
    );
    const place = screen.getByTitle(`${file}:48:13`).element();
    const [path, at] = [...place.children] as HTMLElement[];

    expect(at!.textContent).toBe(":48:13");
    expect(at!.getBoundingClientRect().right).toBeLessThanOrEqual(
      place.getBoundingClientRect().right + 1,
    );
    // As tall as the name of its function, on one line.
    const fn = screen.getByTitle("label").element();
    expect(path!.getBoundingClientRect().height).toBeLessThan(
      fn.getBoundingClientRect().height * 1.5,
    );
  });

  it("says what caused the error, cause after cause, under its message (J29)", async () => {
    const screen = await render(
      <ErrorPanel
        title="Son erreur"
        error={{
          name: "TypeError",
          message: "fetch failed",
          cause: {
            name: "AggregateError",
            code: "ECONNREFUSED",
            message: "",
            cause: { message: "the socket closed" },
          },
        }}
      />,
    );
    const causes = screen.getByRole("list", { name: "Causée par" });
    await expect.element(causes).toBeVisible();
    expect([...causes.element().querySelectorAll("li")].map((item) => item.textContent)).toEqual([
      "AggregateError (ECONNREFUSED) : connexion refusée",
      "Error : the socket closed",
    ]);
  });

  it("gives the detail of a cause under it, as Postgres says which row (J37)", async () => {
    const screen = await render(
      <ErrorPanel
        error={{
          name: "Error",
          message: 'Failed query: insert into "invoices"',
          cause: {
            name: "error",
            code: "23505",
            message: 'duplicate key value violates unique constraint "invoices_number_unique"',
            detail: "Key (number)=(F-1) already exists.",
          },
        }}
      />,
    );
    const causes = screen.getByRole("list", { name: "Causée par" });
    await expect.element(causes).toBeVisible();
    expect([...causes.element().querySelectorAll("li")].map((item) => item.textContent)).toEqual([
      'error (23505) : duplicate key value violates unique constraint "invoices_number_unique"Key (number)=(F-1) already exists.',
    ]);
  });
});
