import { type Extension, StateEffect, StateField } from "@codemirror/state";
import { EditorView, showTooltip, type Tooltip } from "@codemirror/view";

import { i18n } from "#src/i18n/i18n";

// The field of a rename (F2, F-code-outils): over the name, with how many places it is in. Enter
// renames, Escape or a click away gives it up, and the code takes the focus back.

export interface RenameRequest {
  from: number;
  to: number;
  /** The name as it is: the field opens with it, all of it selected. */
  name: string;
  /** Where it is: « 2 occurrences dans ce fichier ». */
  note: string;
  /** Writes the new name; the field closes once it is asked. */
  onRename: (name: string) => void;
}

export const openRename = StateEffect.define<RenameRequest>();
export const closeRename = StateEffect.define<null>();

function fieldDom(view: EditorView, request: RenameRequest) {
  const dom = document.createElement("div");
  dom.className = "cm-rename";
  const input = document.createElement("input");
  input.value = request.name;
  input.spellcheck = false;
  input.autocomplete = "off";
  input.setAttribute("aria-label", i18n.t("editor:rename.newName", { name: request.name }));
  const note = document.createElement("p");
  note.textContent = request.note;
  note.id = `cm-rename-note-${request.from}`;
  input.setAttribute("aria-describedby", note.id);
  dom.append(input, note);
  let done = false;
  const close = (focus: boolean) => {
    if (done) return;
    done = true;
    view.dispatch({ effects: closeRename.of(null) });
    if (focus) view.focus();
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      const name = input.value.trim();
      close(true);
      if (name !== request.name) request.onRename(name);
    } else if (event.key === "Escape") {
      event.preventDefault();
      // The drawer, or the page, would take it too.
      event.stopPropagation();
      close(true);
    }
  });
  // A click elsewhere gives it up, as the code takes the focus.
  input.addEventListener("blur", () => close(false));
  return {
    dom,
    mount: () => {
      input.focus();
      input.select();
    },
  };
}

const renameField = StateField.define<RenameRequest | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(openRename)) return effect.value;
      if (effect.is(closeRename)) return null;
    }
    // The text changed under it (a save merged, a format): the name it was about may be gone.
    return transaction.docChanged ? null : value;
  },
  provide: (field) =>
    showTooltip.from(field, (request): Tooltip | null =>
      request
        ? {
            pos: request.from,
            above: false,
            strictSide: false,
            create: (view) => fieldDom(view, request),
          }
        : null,
    ),
});

// In the frame of the tooltips of the editor (codemirror-look.ts): the colours of a menu.
const renameTheme = EditorView.theme({
  ".cm-rename": {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    padding: "6px",
  },
  ".cm-rename input": {
    minWidth: "20ch",
    padding: "2px 6px",
    borderRadius: "var(--radius-sm)",
    border: "1px solid var(--ring)",
    backgroundColor: "var(--background)",
    color: "var(--foreground)",
    font: "inherit",
    outline: "none",
  },
  ".cm-rename p": {
    margin: "0",
    fontFamily: "var(--font-sans)",
    fontSize: "0.75rem",
    color: "var(--muted-foreground)",
  },
});

/** The field of a rename, opened by `openRename`. */
export function renameFields(): Extension {
  return [renameField, renameTheme];
}
