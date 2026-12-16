import { describe, expect, it, vi } from "vitest";

import { OpenFiles } from "#src/lib/open-files";

// The drafts the language server is told beside the file shown (gardening test of 2026-12-15, K16).

const PAY = "file:///projet/src/pay.ts";
const EVENT = "file:///projet/src/events/paid.event.ts";
const draft = (uri: string, text: string | null | undefined) => ({
  uri,
  languageId: "typescript" as const,
  text,
});

/** What the server is told: `open pay.ts v1: text`. */
function opened() {
  const told: string[] = [];
  const files = new OpenFiles((method, params) => {
    const { textDocument, contentChanges } = params as {
      textDocument: { uri: string; version?: number; text?: string };
      contentChanges?: { text: string }[];
    };
    const verb = method.replace("textDocument/did", "").toLowerCase();
    const text = textDocument.text ?? contentChanges?.[0]?.text;
    const name = textDocument.uri.split("/").at(-1);
    told.push(
      text === undefined ? `${verb} ${name}` : `${verb} ${name} v${textDocument.version}: ${text}`,
    );
  });
  /** What it was told since the last time. */
  const since = () => told.splice(0);
  return { files, since };
}

describe("the files the language server reads as the console has them", () => {
  it("opens the drafts known once the server is ready, then each as it is read or saved", () => {
    const { files, since } = opened();
    files.setDrafts("h1", [draft(EVENT, "one"), draft(PAY, undefined)]);
    expect(since()).toEqual([]);

    files.start();
    expect(since()).toEqual(["open paid.event.ts v1: one"]);
    files.setDrafts("h1", [draft(EVENT, "one"), draft(PAY, "pay")]);
    expect(since()).toEqual(["open pay.ts v1: pay"]);
    files.setDrafts("h1", [draft(EVENT, "two"), draft(PAY, "pay")]);
    expect(since()).toEqual(["change paid.event.ts v2: two"]);
  });

  it("opens a file once: what its editor shows goes before its draft, read again when it is left", () => {
    const { files, since } = opened();
    files.start();
    files.setDrafts("h1", [draft(PAY, "saved")]);
    const shown = files.show(PAY, "typescript", "saved");
    expect(since()).toEqual(["open pay.ts v1: saved"]);

    shown.change("typed");
    // Saved from another tab: not over what is typed here.
    files.setDrafts("h1", [draft(PAY, "elsewhere")]);
    expect(since()).toEqual(["change pay.ts v2: typed"]);
    shown.hide();
    expect(since()).toEqual(["change pay.ts v3: elsewhere"]);

    // Shown again before its first editor leaves it: the first closes nothing.
    const first = files.show(PAY, "typescript", "first");
    files.show(PAY, "typescript", "second");
    since();
    first.change("late");
    first.hide();
    expect(since()).toEqual([]);
  });

  it("closes a file with no draft once it is left, and opens it again at its first version", () => {
    const { files, since } = opened();
    files.start();
    files.show(PAY, "typescript", "one").hide();
    files.show(PAY, "typescript", "two");
    expect(since()).toEqual(["open pay.ts v1: one", "close pay.ts", "open pay.ts v1: two"]);
  });

  it("closes a draft discarded, or that deletes its file", () => {
    const { files, since } = opened();
    files.start();
    files.setDrafts("h1", [draft(EVENT, "one"), draft(PAY, "pay")]);
    since();
    files.setDrafts("h1", [draft(PAY, "pay")]);
    expect(since()).toEqual(["close paid.event.ts"]);
    files.setDrafts("h1", [draft(PAY, null)]);
    expect(since()).toEqual(["close pay.ts"]);
  });

  it("keeps a draft committed, which the folder of the branch does not have yet", () => {
    const { files, since } = opened();
    files.start();
    files.setDrafts("h1", [draft(EVENT, "one")]);
    since();
    files.setDrafts("h2", []);
    expect(since()).toEqual([]);

    // Changed again, then that discarded: as it was committed.
    files.setDrafts("h2", [draft(EVENT, "two")]);
    files.setDrafts("h2", []);
    expect(since()).toEqual(["change paid.event.ts v2: two", "change paid.event.ts v3: one"]);
    // Deleted, and that committed: closed for good.
    files.setDrafts("h2", [draft(EVENT, null)]);
    files.setDrafts("h3", []);
    expect(since()).toEqual(["close paid.event.ts"]);
  });

  it("gives a trial its texts, then each file what it had, with what was typed or saved since", () => {
    const { files, since } = opened();
    files.start();
    files.setDrafts("h1", [draft(EVENT, "one")]);
    const shown = files.show(PAY, "typescript", "pay");
    const listener = vi.fn<() => void>();
    files.onDrafts(listener);
    since();

    const trial = files.trial();
    trial.write(PAY, "typescript", "pay tried");
    trial.write(EVENT, "typescript", "one tried");
    trial.write("file:///projet/src/read.ts", "typescript", "read");
    expect(since()).toEqual([
      "change pay.ts v2: pay tried",
      "change paid.event.ts v2: one tried",
      "open read.ts v1: read",
    ]);
    shown.change("pay typed");
    files.setDrafts("h1", [draft(EVENT, "two")]);
    expect(since()).toEqual([]);

    trial.end();
    expect(since()).toEqual([
      "change pay.ts v3: pay typed",
      "change paid.event.ts v3: two",
      "close read.ts",
    ]);
    expect(listener).toHaveBeenCalledOnce();
  });

  it("says when the server was told something of the drafts, and only then", () => {
    const { files } = opened();
    files.start();
    const listener = vi.fn<() => void>();
    const stop = files.onDrafts(listener);
    const shown = files.show(PAY, "typescript", "pay");
    files.setDrafts("h1", [draft(PAY, "pay saved")]);
    shown.change("pay saved");
    expect(listener).not.toHaveBeenCalled();
    files.setDrafts("h1", [draft(PAY, "pay saved"), draft(EVENT, "one")]);
    files.setDrafts("h1", [draft(PAY, "pay saved"), draft(EVENT, "one")]);
    expect(listener).toHaveBeenCalledOnce();
    stop();
    files.setDrafts("h1", []);
    expect(listener).toHaveBeenCalledOnce();
  });
});
