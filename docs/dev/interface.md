# Interface conventions

Every page and control of the console follows these rules, so that the same thing looks and
behaves the same everywhere. They apply to new and changed code; an existing page that differs is
brought in line by a task of its own, not in passing. A pattern that none of them covers is asked
before it is built, then added here.

The [README of the console](../../apps/web/README.md) says how pages load, fail and validate their
forms; this guide says how they look and respond.

## Pages

- A list page has three rows, each aligned on one grid: the title, the search (it takes the free
  width) and the views; then the filters, as chips, as on the runs page; then the data (table,
  cards or anything else). The runs page is the model.
- The main action of a list ("New project") sits right of the search, never in the top bar.
- A detail opened from a list is a side panel. A list whose items have no detail says so; it does
  not open nothing.
- Every panel that can change size is resized by dragging its border, and keeps its size.

## Controls

- Every control is the console's own (`src/components/ui`): no tooltip, menu or select left to the
  browser. A tooltip, a popover and a menu are styled, and a popover points to what opened it.
- Deleting or removing is a red trash icon button (`IconButton`), never a cross, and never with a
  "Cancel" beside it.
- What cannot be undone (deleting, discarding a change) asks for confirmation first
  (`confirm-deletion.tsx` for what has a name to type).
- A read-only item shows a lock badge "readonly", not a sentence: the items of a list keep one
  height.
- A segmented switch between two views (form / code) takes the full width of its panel; any other
  switch keeps its own size.
- A right click on a row of a table, a node or an item of a list opens the same menu as its "⋯"
  button.
- Dragging starts after a short press, about 150 ms, so that a click is never taken for a drag.
- A message about something that ended (saved, failed) is a toast at the bottom right, which can be
  closed. A banner is only for a state that lasts, and has a close button when it can be ignored.
- A button says what it does: "Open test mode", not "Test".

## Status and colors

- One icon and one color per status, from one map, everywhere: lists, badges, charts. A status
  still loading shows a spinning icon, never the last one known.
- The environments: Local green, Dev blue, Staging amber, Production pink or purple.
- Code, logs, events and charts are colored. A block of code is highlighted, never plain gray.

## Words

Texts follow the [translation guide](translations.md): never in the code, a whole sentence per key,
English and French together.
