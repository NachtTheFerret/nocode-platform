/** The languages the language server reads, by the id the protocol gives them. */
export type LanguageId = "typescript" | "typescriptreact" | "javascript" | "javascriptreact";

/** A draft of a branch: its text, null when it deletes the file, undefined while it is not read. */
export interface DraftFile {
  uri: string;
  languageId: LanguageId;
  text: string | null | undefined;
}

/** A file an editor shows, whose text is what is typed there. */
export interface ShownFile {
  change(text: string): void;
  /** Left by its editor: its draft is read again, or the file of the branch. */
  hide(): void;
}

/**
 * The files the language server reads as the console has them rather than in the folder of the
 * branch: the one an editor shows, and the drafts of the others. The server knew the first alone:
 * a workflow that imports an event created just before it, a draft too, was underlined in red
 * (gardening test of 2026-12-15, K16). Each is open once, whoever has it open.
 *
 * A draft that is committed stays open: the folder of the branch has it once the checks ran only,
 * and the server does not see a folder change.
 */
export class OpenFiles {
  /** What the server has open, as it was last told. */
  private readonly open = new Map<string, { version: number; text: string }>();
  private readonly drafts = new Map<string, { languageId: LanguageId; text: string }>();
  private readonly committed = new Map<string, { languageId: LanguageId; text: string }>();
  private readonly shown = new Map<string, ShownFile>();
  private readonly listeners = new Set<() => void>();
  private head: string | undefined;
  private started = false;

  constructor(private readonly notify: (method: string, params: unknown) => void) {}

  /** The server is ready: it is told the drafts known by then. */
  start() {
    this.started = true;
    for (const uri of this.drafts.keys()) this.settle(uri);
  }

  /** Opens a file for an editor, once the server is ready: what it shows goes before its draft. */
  show(uri: string, languageId: LanguageId, text: string): ShownFile {
    const file: ShownFile = {
      change: (next) => {
        if (this.shown.get(uri) === file) this.write(uri, languageId, next);
      },
      hide: () => {
        // Shown by another editor since: it has the file now.
        if (this.shown.get(uri) !== file) return;
        this.shown.delete(uri);
        this.settle(uri);
      },
    };
    this.shown.set(uri, file);
    this.write(uri, languageId, text);
    return file;
  }

  /**
   * The drafts of the branch, at the head they were read at. One that is gone was discarded, or,
   * when the head moved too, committed.
   */
  setDrafts(head: string, files: readonly DraftFile[]) {
    const moved = this.head !== undefined && head !== this.head;
    this.head = head;
    const listed = new Set(files.map((file) => file.uri));
    let changed = false;
    for (const [uri, draft] of this.drafts) {
      if (listed.has(uri)) continue;
      this.drafts.delete(uri);
      if (moved) this.committed.set(uri, draft);
      changed = this.settle(uri) || changed;
    }
    for (const { uri, languageId, text } of files) {
      if (text === undefined) continue;
      if (text === null) {
        this.drafts.delete(uri);
        this.committed.delete(uri);
      } else {
        this.drafts.set(uri, { languageId, text });
      }
      changed = this.settle(uri) || changed;
    }
    if (changed) for (const listener of this.listeners) listener();
  }

  /** Listens to the drafts the server was told: what it says of the other files may change. */
  onDrafts(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** A file no editor shows: as its draft has it, or closed. Whether the server was told. */
  private settle(uri: string) {
    if (!this.started || this.shown.has(uri)) return false;
    const known = this.drafts.get(uri) ?? this.committed.get(uri);
    if (known) return this.write(uri, known.languageId, known.text);
    if (!this.open.delete(uri)) return false;
    this.notify("textDocument/didClose", { textDocument: { uri } });
    return true;
  }

  private write(uri: string, languageId: LanguageId, text: string) {
    const open = this.open.get(uri);
    if (open?.text === text) return false;
    const version = (open?.version ?? 0) + 1;
    this.open.set(uri, { version, text });
    if (open) {
      this.notify("textDocument/didChange", {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
    } else {
      this.notify("textDocument/didOpen", {
        textDocument: { uri, languageId, version, text },
      });
    }
    return true;
  }
}
