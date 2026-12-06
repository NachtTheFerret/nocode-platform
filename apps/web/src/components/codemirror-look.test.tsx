// The caret and the selection of an editor of code, as CodeMirror draws them (`drawSelection`):
// in the colours of the console, dark or light, never in those of CodeMirror's light base theme.
import "../styles.css";
import { EditorState } from "@codemirror/state";
import { drawSelection, EditorView } from "@codemirror/view";
import { describe, expect, it, onTestFinished } from "vitest";

import { theme } from "#src/components/codemirror-look";
import { applyPreferences, DEFAULT_PREFERENCES } from "#src/lib/preferences";

/** The page in a theme, and back to the default once the test ends. */
function themed(shade: "dark" | "light") {
  applyPreferences({ ...DEFAULT_PREFERENCES, theme: shade });
  onTestFinished(() => applyPreferences(DEFAULT_PREFERENCES));
}

/** An editor as the editor of the files makes it: it draws its own caret and selection. */
function editor() {
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc: "const count = 1;\nconst list = [1, 2];\n",
      extensions: [drawSelection(), theme],
    }),
  });
  onTestFinished(() => view.destroy());
  return view;
}

/** A background as the page computes it. */
function computed(background: string) {
  const probe = document.createElement("div");
  probe.style.backgroundColor = background;
  document.body.append(probe);
  const value = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return value;
}

const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);

describe("the look of code", () => {
  for (const shade of ["dark", "light"] as const) {
    it(`draws its caret and its selection in the colours of a ${shade} console`, async () => {
      themed(shade);
      const view = editor();
      view.focus();
      view.dispatch({ selection: { anchor: 0, head: 16 } });
      await expect.poll(() => document.querySelector(".cm-selectionBackground")).toBeTruthy();

      // The blue of a chosen row, light under the code: not the lilac #d7d4f0 of CodeMirror.
      await expect
        .poll(() => style(".cm-selectionBackground").backgroundColor)
        .toBe(computed("color-mix(in oklch, var(--selected-border) 34%, transparent)"));
      view.contentDOM.blur();
      await expect
        .poll(() => style(".cm-selectionBackground").backgroundColor)
        .toBe(computed("color-mix(in oklch, var(--selected-border) 20%, transparent)"));

      // The caret in the colour of the text: CodeMirror's is black, unseen on a dark page.
      view.focus();
      view.dispatch({ selection: { anchor: 3 } });
      await expect.poll(() => document.querySelector(".cm-cursor-primary")).toBeTruthy();
      expect(style(".cm-cursor-primary").borderLeftColor).toBe(
        getComputedStyle(document.body).color,
      );
    });
  }
});
