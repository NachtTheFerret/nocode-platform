import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { errorMessage, useAppForm } from "#src/components/form";

/** A form whose server refuses, as the generated client throws: a status, its body in `info`. */
function RefusedForm({ info }: { info?: unknown }) {
  const form = useAppForm({
    defaultValues: {},
    onSubmit: async () => {
      throw Object.assign(new Error(), { status: 415, info });
    },
  });
  return (
    <form.AppForm>
      <form.Form>
        <form.SubmitButton>Send</form.SubmitButton>
      </form.Form>
    </form.AppForm>
  );
}

describe("errorMessage", () => {
  it("says a failed fetch as the forms do, not as the browser does", () => {
    expect(errorMessage(new TypeError("Failed to fetch"))).toBe(
      "The server could not be reached: try again.",
    );
  });
});

describe("a form", () => {
  it("says the status of a refusal that has no message", async () => {
    const screen = await render(<RefusedForm />);
    await screen.getByRole("button", { name: "Send" }).click();
    await expect.element(screen.getByRole("alert")).toHaveTextContent("The server answered 415.");
  });

  it("says the message of the API, which the generated client keeps aside", async () => {
    const screen = await render(
      <RefusedForm info={{ message: "This type of file is not accepted" }} />,
    );
    await screen.getByRole("button", { name: "Send" }).click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("This type of file is not accepted");
  });
});
