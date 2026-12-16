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

/** Texts the language server reads for a while in place of what the console has. */
export interface Trial {
  /** Gives a file a text: the first one opens it when it was not. */
  write(uri: string, languageId: LanguageId, text: string): void;
  /** Each file is again what its editor shows, its draft, or the file of the branch. */
  end(): void;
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
  /** What each editor shows, the trial's text or not. */
  private readonly typed = new Map<string, { languageId: LanguageId; text: string }>();
  /** The files a trial gives its texts to: nothing else writes them until it ends. */
  private readonly tried = new Set<string>();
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
        if (this.shown.get(uri) !== file) return;
        this.typed.set(uri, { languageId, text: next });
        this.settle(uri);
      },
      hide: () => {
        // Shown by another editor since: it has the file now.
        if (this.shown.get(uri) !== file) return;
        this.shown.delete(uri);
        this.typed.delete(uri);
        this.settle(uri);
      },
    };
    this.shown.set(uri, file);
    this.typed.set(uri, { languageId, text });
    this.settle(uri);
    return file;
  }

  /**
   * Gives the server texts nothing has yet, to ask it what they would be refused for: a rename
   * before it is written. One at a time; what is typed or saved meanwhile is told once it ends.
   */
  trial(): Trial {
    return {
      write: (uri, languageId, text) => {
        this.tried.add(uri);
        this.write(uri, languageId, text);
      },
      end: () => {
        const tried = [...this.tried];
        this.tried.clear();
        let changed = false;
        for (const uri of tried) changed = this.settle(uri) || changed;
        if (changed) for (const listener of this.listeners) listener();
      },
    };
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

  /**
   * A file as its editor shows it, or else as its draft has it, or closed. Whether the server was
   * told. An editor shows a file once the server is ready; a draft may be known before.
   */
  private settle(uri: string) {
    if (this.tried.has(uri)) return false;
    const typed = this.typed.get(uri);
    if (!typed && !this.started) return false;
    const known = typed ?? this.drafts.get(uri) ?? this.committed.get(uri);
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
