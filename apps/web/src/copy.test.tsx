// A copy, from a button, a menu or the c key: what is copied, what is said, and where the focus
// stays, through the Clipboard API or, outside a secure context, through a selection.
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";

import {
  getCheckEnvironmentMockHandler,
  getListEnvironmentRunsMockHandler,
  getListEnvironmentWorkflowsMockHandler,
  getListProjectsMockHandler,
  getReadEnvironmentRunMockHandler,
} from "#src/api/generated/api.msw";
import { CopyButton } from "#src/components/copy-button";
import { copyAndAnnounce, copyText } from "#src/lib/clipboard";
import { LOCAL, PROJECT, project, run, RUN, runs, up, workflows } from "#src/test-fixtures";
import { mockApi, renderApp } from "#src/testing";

mockApi(
  getListProjectsMockHandler({ projects: [project] }),
  getCheckEnvironmentMockHandler(up),
  getListEnvironmentWorkflowsMockHandler(workflows),
  getListEnvironmentRunsMockHandler(runs),
  getReadEnvironmentRunMockHandler(run),
);

afterEach(() => {
  vi.restoreAllMocks();
});

/** The one live region of the page, once it says something. */
const said = () => document.querySelector('[role="status"][aria-live="polite"]')?.textContent ?? "";

/** A page served over plain http at an address of the local network: no Clipboard API. */
function notSecure() {
  vi.spyOn(window, "isSecureContext", "get").mockReturnValue(false);
}

describe("a copy", () => {
  it("goes through the Clipboard API in a secure context", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const execCommand = vi.spyOn(document, "execCommand");

    expect(await copyText("0198f0b2")).toBe(true);

    expect(writeText).toHaveBeenCalledWith("0198f0b2");
    expect(execCommand).not.toHaveBeenCalled();
  });

  it("goes through a selection elsewhere, which leaves the focus where it was", async () => {
    notSecure();
    let copied = "";
    vi.spyOn(document, "execCommand").mockImplementation((command) => {
      copied = command === "copy" ? (document.activeElement as HTMLTextAreaElement).value : "";
      return command === "copy";
    });
    const screen = await render(<button type="button">Copier</button>);
    const button = screen.getByRole("button").element() as HTMLButtonElement;
    button.focus();

    expect(await copyText("0198f0b2")).toBe(true);

    expect(copied).toBe("0198f0b2");
    expect(document.activeElement).toBe(button);
    expect(document.querySelectorAll("textarea")).toHaveLength(0);
  });

  it("says when it failed, both ways", async () => {
    notSecure();
    vi.spyOn(document, "execCommand").mockReturnValue(false);

    expect(await copyAndAnnounce("0198f0b2", "Identifiant copié")).toBe(false);

    await expect.poll(said).toBe("La copie a échoué");
  });

  it("keeps the focus on its button, and shows it copied, outside a secure context", async () => {
    notSecure();
    vi.spyOn(document, "execCommand").mockReturnValue(true);
    const screen = await render(<CopyButton value="0198f0b2" label="Copier l'identifiant" />);
    const button = screen.getByRole("button", { name: "Copier l'identifiant" });

    await button.click();

    await expect.element(button).toHaveAttribute("data-state", "copied");
    await expect.element(button).toHaveFocus();
  });

  it("copies the id of the chosen run with c, and says so", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const screen = await renderApp(
      `/projects/${PROJECT}/environments/${LOCAL}/runs?run=${encodeURIComponent(RUN)}`,
    );
    await expect.element(screen.getByRole("table", { name: "Runs" })).toBeVisible();
    // The keys of the page are bound once it is drawn: from the list, not from a field.
    screen.getByRole("heading", { name: "Runs", level: 1 }).element().focus();

    await userEvent.keyboard("c");

    await expect.poll(() => writeText.mock.calls[0]?.[0]).toBe(RUN);
    await expect.poll(said).toBe("Identifiant copié");
  });
});
