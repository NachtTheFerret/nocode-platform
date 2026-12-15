import { ChevronRight, CircleX, FileCode } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { CodeView } from "#src/components/code-view";
import { CopyButton } from "#src/components/copy-button";
import { causesOf, codeWords } from "#src/lib/error-causes";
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

// A stack is text the project sends, and a message that ends up in it may come from anyone (the
// input of a run, the body of an answer it threw with). Its reading is linear and bounded: no
// expression that backtracks over a line, a cap on what is read and on what is drawn.

/** What is read of a stack: V8 writes ten frames by default, a few kilobytes. */
export const STACK_LIMIT = 64_000;
/** A line longer than this is no frame V8 wrote (a message made to look like one): not parsed. */
const LINE_LIMIT = 1000;
/** The frames drawn: those after are counted, and the raw stack, copied whole, has them. */
export const FRAME_LIMIT = 200;

const FRAME_LINE = /^\s+at /;
/** The `:line:column` that ends a location, tried only from each `:`: linear. */
const LOCATION = /:(\d+):(\d+)$/;

function located(text: string) {
  const found = LOCATION.exec(text);
  return found
    ? { file: text.slice(0, found.index), line: Number(found[1]), column: Number(found[2]) }
    : null;
}

function ownerOf(file: string | null): Frame["owner"] {
  const path = (file ?? "").replaceAll("\\", "/");
  if (path.startsWith("node:") || path === "") {
    return "node";
  }
  if (path.includes("/node_modules/")) {
    return "dependency";
  }
  if (path.includes("packages/workflow/") || path.includes("@repo/workflow")) {
    return "engine";
  }
  return /\/dist\/[^/]+\.js$/.test(path) ? "bundle" : "app";
}

/** `at fn (file:line:col)`, `at file:line:col` or `at async fn (…)`, as V8 writes a frame. */
function frameOf(raw: string): Frame {
  const body = raw
    .trim()
    .replace(/^at\s+/, "")
    .replace(/^async\s+/, "");
  if (body.length > LINE_LIMIT) {
    return {
      raw,
      fn: `${body.slice(0, LINE_LIMIT)}…`,
      file: null,
      line: null,
      column: null,
      owner: "node",
    };
  }
  // The location is in the parentheses after the first ` (`, as V8 writes them: a path may hold
  // one too (`C:\Program Files (x86)\…`), a name of function never does.
  const open = body.endsWith(")") ? body.indexOf(" (") : -1;
  const inner = open > 0 ? located(body.slice(open + 2, -1)) : null;
  const where = inner ?? located(body);
  const fn = inner ? body.slice(0, open).trimEnd() : where ? null : body;
  return {
    raw,
    fn,
    file: where?.file ?? null,
    line: where?.line ?? null,
    column: where?.column ?? null,
    owner: ownerOf(where?.file ?? null),
  };
}

/**
 * The frames of a stack, after the lines of its message. `cut`: the stack was longer than what is
 * read of it.
 */
export function parseStack(stack: string): { head: string; frames: Frame[]; cut: boolean } {
  const cut = stack.length > STACK_LIMIT;
  const lines = (cut ? stack.slice(0, STACK_LIMIT) : stack).split("\n");
  const first = lines.findIndex((line) => FRAME_LINE.test(line));
  const head = (first < 0 ? lines : lines.slice(0, first)).join("\n").trim();
  const frames =
    first < 0
      ? []
      : lines
          .slice(first)
          .filter((line) => FRAME_LINE.test(line))
          .map(frameOf);
  return { head, frames, cut };
}

/**
 * The fields of an error: only an object has some. A string, a number or an array that a project
 * sends is its message, never a field per character.
 */
function fieldsOf(error: unknown): Record<string, unknown> {
  if (typeof error === "object" && error !== null && !Array.isArray(error)) {
    return error as Record<string, unknown>;
  }
  return { message: typeof error === "string" ? error : String(JSON.stringify(error)) };
}

/**
 * An error of the journal: its name, message and status first, then its stack trace with the
 * frames of the project's code standing out, those of the engine, the dependencies and Node folded.
 */
export function ErrorPanel({ error, title }: { error: unknown; title?: string }) {
  const { t } = useTranslation(["errors", "common"]);
  // Once per error, not per render: a run that moves renders every 2 s.
  const { name, message, status, stack, parsed, rest } = useMemo(() => {
    const fields = fieldsOf(error);
    const { stack: raw, ...others } = fields;
    const text = typeof raw === "string" ? raw : null;
    return {
      name: typeof fields.name === "string" ? fields.name : "Error",
      // Its other fields are listed under it: not written out a second time in its message.
      message: typeof fields.message === "string" ? fields.message : undefined,
      status: typeof fields.status === "number" ? fields.status : null,
      stack: text,
      parsed: text ? parseStack(text) : null,
      rest: others,
    };
  }, [error]);
  const extra = Object.keys(rest).some((key) => !["name", "message"].includes(key));
  const causes = useMemo(() => causesOf(error), [error]);

  return (
    <section className="@container min-w-0 overflow-hidden rounded-lg border border-status-failed/40 bg-status-failed/5">
      {/* The copy of the stack on the line of the title: the message has the whole width under
          them, a narrow panel included. */}
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 border-b border-status-failed/30 px-3 py-2">
        <CircleX aria-hidden className="size-4 shrink-0 text-status-failed" />
        <h3 className="text-xs font-medium">{title ?? t("title")}</h3>
        {stack ? <CopyButton value={stack} label={t("copyStack")} /> : <span />}
        <p className="col-span-2 col-start-2 font-mono text-(length:--code-size) wrap-anywhere text-status-failed">
          <span className="font-semibold">{name}</span>
          {status !== null && <span className="ml-1 opacity-80">({status})</span>}
          {t("common:afterLabel", { text: message ?? t("noMessage") })}
        </p>
        {/* What caused it: « fetch failed » says nothing of an address that does not exist (J29). */}
        {causes.length > 0 && (
          <ul
            aria-label={t("causedBy")}
            className="col-span-2 col-start-2 flex flex-col gap-0.5 font-mono text-(length:--code-size) wrap-anywhere text-status-failed/85"
          >
            {causes.map((cause, index) => (
              <li key={index} style={{ paddingLeft: `${index}ch` }}>
                {t("common:labelled", {
                  label: cause.code ? `${cause.name} (${cause.code})` : cause.name,
                  text: cause.message || codeWords(cause.code) || t("noMessage"),
                })}
                {/* Which row Postgres refused: « Key (number)=(F-1) already exists. » (J37). */}
                {cause.detail && <span className="block opacity-80">{cause.detail}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      {parsed && parsed.frames.length > 0 && <Frames frames={parsed.frames} cut={parsed.cut} />}
      {extra && (
        <CodeView
          value={rest}
          title={t("allFields")}
          filename="erreur"
          className="rounded-none border-x-0 border-t border-b-0 border-status-failed/30"
        />
      )}
    </section>
  );
}

function Frames({ frames, cut }: { frames: Frame[]; cut: boolean }) {
  const { t } = useTranslation("errors");
  const shown = frames.slice(0, FRAME_LIMIT);
  const more = frames.length - shown.length;
  // The frames in runs of the same owner: the project's code shown, the others folded.
  const groups: { owner: Frame["owner"]; frames: Frame[] }[] = [];
  for (const frame of shown) {
    const last = groups.at(-1);
    if (last && last.owner === frame.owner && frame.owner !== "app") {
      last.frames.push(frame);
    } else {
      groups.push({ owner: frame.owner, frames: [frame] });
    }
  }
  return (
    // Its text starts where that of the header does (12 px in).
    <ol className="space-y-0.5 px-1.5 py-2 font-mono text-xs">
      {groups.map((group, index) =>
        group.owner === "app" || group.owner === "bundle" ? (
          group.frames.map((frame, inner) => <FrameLine key={`${index}-${inner}`} frame={frame} />)
        ) : (
          <Folded key={index} owner={group.owner} frames={group.frames} />
        ),
      )}
      {(more > 0 || cut) && (
        <li className="px-1.5 py-0.5 font-sans text-muted-foreground">
          {more > 0
            ? t(cut ? "moreFramesAtLeast" : "moreFrames", { count: more })
            : t("stackGoesOn")}
        </li>
      )}
    </ol>
  );
}

function FrameLine({ frame }: { frame: Frame }) {
  const { t } = useTranslation("errors");
  const at = frame.line !== null ? `:${frame.line}:${frame.column}` : "";
  const location = frame.file ? `${frame.file}${at}` : "";
  return (
    // In a narrow panel, on two lines: the function, then its location whole, which wraps. From
    // `@md`, on one line, where only the path is cut: its line and column stay in sight.
    <li
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-2 rounded px-1.5 py-0.5 @md:flex-nowrap",
        frame.owner === "app" ? "bg-status-failed/10 text-foreground" : "text-muted-foreground",
      )}
    >
      <FileCode aria-hidden className="size-3.5 shrink-0" />
      <span
        className="min-w-0 flex-1 wrap-anywhere @md:max-w-[45%] @md:flex-none @md:truncate"
        title={frame.fn ?? undefined}
      >
        {frame.fn ?? t("anonymous")}
      </span>
      {location && (
        <>
          <span
            className={cn(
              "order-last min-w-0 basis-full pl-5.5 @md:order-none @md:flex @md:min-w-0 @md:flex-1 @md:basis-auto @md:pl-0",
              // On the tint of a frame of the project, the muted grey reads below 4.5:1.
              frame.owner === "app" ? "text-foreground/75" : "text-muted-foreground",
            )}
            title={location}
          >
            {/* Cut on one line from `@md`: Chromium would still break at a `<wbr>` there. */}
            <span className="@md:min-w-0 @md:truncate @md:[&_wbr]:hidden">
              <Path file={frame.file ?? ""} />
            </span>
            <span className="@md:shrink-0">{at}</span>
          </span>
          <CopyButton
            value={location}
            label={t("copyLocation", { location })}
            className="ml-auto shrink-0"
          />
        </>
      )}
    </li>
  );
}

/**
 * A path that wraps after a `/` (or a `\`) rather than inside a name, or after its hyphen. A name
 * longer than a narrow line still may.
 */
function Path({ file }: { file: string }) {
  const parts = file.split(/(?<=[/\\])/);
  return parts.map((part, index) => (
    <Fragment key={index}>
      {part.length <= 32 ? <span className="whitespace-nowrap">{part}</span> : part}
      {index < parts.length - 1 && <wbr />}
    </Fragment>
  ));
}

function Folded({ owner, frames }: { owner: Frame["owner"]; frames: Frame[] }) {
  const { t } = useTranslation("errors");
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-[max(1.5rem,24px)] items-center gap-1 rounded px-1.5 py-1 font-sans text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3.5 transition-[rotate] duration-fast ease-move motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
        {t(`frames.${owner}`, { count: frames.length })}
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
