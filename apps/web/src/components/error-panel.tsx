import { ChevronRight, CircleX, FileCode } from "lucide-react";
import { useState } from "react";

import { CodeView } from "#src/components/code-view";
import { CopyButton } from "#src/components/copy-button";
import { cn } from "#src/lib/utils";

/** A frame of a V8 stack trace, and whose code it is. */
export interface Frame {
  raw: string;
  fn: string | null;
  file: string | null;
  line: number | null;
  column: number | null;
  owner: "app" | "engine" | "dependency" | "node" | "bundle";
}

/** Reads `at fn (file:line:col)`, `at file:line:col` and `at async fn (…)`, the frames of V8. */
export function parseStack(stack: string): { head: string; frames: Frame[] } {
  const lines = stack.split("\n");
  const first = lines.findIndex((line) => /^\s+at /.test(line));
  const head = (first < 0 ? lines : lines.slice(0, first)).join("\n").trim();
  const frames = (first < 0 ? [] : lines.slice(first))
    .filter((line) => /^\s+at /.test(line))
    .map((raw): Frame => {
      const body = raw
        .trim()
        .replace(/^at\s+/, "")
        .replace(/^async\s+/, "");
      const withFn = /^(.*?)\s+\((.*):(\d+):(\d+)\)$/.exec(body);
      const bare = /^(.*):(\d+):(\d+)$/.exec(body);
      const [fn, file, line, column] = withFn
        ? [withFn[1]!, withFn[2]!, withFn[3]!, withFn[4]!]
        : bare
          ? [null, bare[1]!, bare[2]!, bare[3]!]
          : [body, null, null, null];
      const path = (file ?? "").replaceAll("\\", "/");
      const owner: Frame["owner"] =
        path.startsWith("node:") || path === ""
          ? "node"
          : path.includes("/node_modules/")
            ? "dependency"
            : /packages\/workflow\/|@repo\/workflow/.test(path)
              ? "engine"
              : /\/dist\/[^/]+\.js$/.test(path)
                ? "bundle"
                : "app";
      return {
        raw,
        fn,
        file,
        line: line ? Number(line) : null,
        column: column ? Number(column) : null,
        owner,
      };
    });
  return { head, frames };
}

const OWNER: Record<Frame["owner"], string> = {
  app: "du projet",
  engine: "du moteur",
  dependency: "des dépendances",
  node: "de Node",
  bundle: "du bundle, sans source map",
};

/**
 * An error of the journal: its name, message and status first, then its stack trace with the
 * frames of the project's code standing out, those of the engine, the dependencies and Node folded.
 */
export function ErrorPanel({ error, title = "Erreur" }: { error: unknown; title?: string }) {
  const value = (error ?? {}) as {
    name?: unknown;
    message?: unknown;
    stack?: unknown;
    status?: unknown;
  };
  const name = typeof value.name === "string" ? value.name : "Error";
  const message = typeof value.message === "string" ? value.message : JSON.stringify(error);
  const stack = typeof value.stack === "string" ? value.stack : null;
  const parsed = stack ? parseStack(stack) : null;
  const { stack: _stack, ...rest } = value;
  const extra = Object.keys(rest).filter((key) => !["name", "message"].includes(key));

  return (
    <section className="min-w-0 overflow-hidden rounded-lg border border-status-failed/40 bg-status-failed/5">
      <div className="flex items-start gap-2 border-b border-status-failed/30 px-3 py-2">
        <CircleX aria-hidden className="mt-0.5 size-4 shrink-0 text-status-failed" />
        <div className="min-w-0 flex-1">
          <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
          <p className="font-mono text-sm break-words text-status-failed">
            <span className="font-semibold">{name}</span>
            {typeof value.status === "number" && (
              <span className="ml-1 opacity-80">({value.status})</span>
            )}{" "}
            : {message}
          </p>
        </div>
        {stack && <CopyButton value={stack} label="Copier la pile brute" />}
      </div>
      {parsed && parsed.frames.length > 0 && <Frames frames={parsed.frames} />}
      {extra.length > 0 && (
        <div className="p-2">
          <CodeView value={rest} title="Tous les champs de l'erreur" filename="erreur" />
        </div>
      )}
    </section>
  );
}

function Frames({ frames }: { frames: Frame[] }) {
  // The frames in runs of the same owner: the project's code shown, the others folded.
  const groups: { owner: Frame["owner"]; frames: Frame[] }[] = [];
  for (const frame of frames) {
    const last = groups.at(-1);
    if (last && last.owner === frame.owner && frame.owner !== "app") {
      last.frames.push(frame);
    } else {
      groups.push({ owner: frame.owner, frames: [frame] });
    }
  }
  return (
    <ol className="space-y-0.5 p-2 font-mono text-xs">
      {groups.map((group, index) =>
        group.owner === "app" || group.owner === "bundle" ? (
          group.frames.map((frame, inner) => <FrameLine key={`${index}-${inner}`} frame={frame} />)
        ) : (
          <Folded key={index} owner={group.owner} frames={group.frames} />
        ),
      )}
    </ol>
  );
}

function FrameLine({ frame }: { frame: Frame }) {
  const location = frame.file
    ? `${frame.file}${frame.line !== null ? `:${frame.line}:${frame.column}` : ""}`
    : "";
  return (
    <li
      className={cn(
        "flex min-w-0 items-center gap-2 rounded px-2 py-0.5",
        frame.owner === "app" ? "bg-status-failed/10 text-foreground" : "text-muted-foreground",
      )}
    >
      <FileCode aria-hidden className="size-3.5 shrink-0" />
      <span className="shrink-0">{frame.fn ?? "(anonyme)"}</span>
      <span className="min-w-0 truncate text-muted-foreground" title={location}>
        {location}
      </span>
      {location && (
        <CopyButton value={location} label={`Copier ${location}`} className="ml-auto shrink-0" />
      )}
    </li>
  );
}

function Folded({ owner, frames }: { owner: Frame["owner"]; frames: Frame[] }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1 rounded px-2 py-0.5 text-muted-foreground hover:text-foreground"
      >
        <ChevronRight
          aria-hidden
          className={cn("size-3.5 transition-transform", open && "rotate-90")}
        />
        {frames.length} cadre{frames.length > 1 ? "s" : ""} {OWNER[owner]}
      </button>
      {open && (
        <ol className="ml-4 space-y-0.5">
          {frames.map((frame, index) => (
            <FrameLine key={index} frame={frame} />
          ))}
        </ol>
      )}
    </li>
  );
}
