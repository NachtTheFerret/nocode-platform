import { memo, type ReactNode } from "react";

import { elementOf } from "#src/components/element-links";
import { inlineCode } from "#src/components/ui/inline-code";
import { sentenceLink } from "#src/components/ui/text-link";
import { cn } from "#src/lib/utils";

// The documentation a project writes, in a Markdown of a few things: headings (#, ##, ###),
// paragraphs, lists (- or 1.), code blocks (```), and in a line **bold**, *italic*, `code` and
// [links](https://…). Drawn as React nodes, never as HTML: a tag in the text stays text, and a
// link goes to http(s) or mailto only. A link to an element of the project (`workflow:create-order`,
// `route:POST:/orders`, `event:order.paid`, written by the editor's documentation) is drawn as the
// element, with its icon and its kind (#src/components/element-links).

type Block =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "code"; text: string };

/** The blocks of a text, line by line. */
export function blocksOf(source: string): Block[] {
  const blocks: Block[] = [];
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) {
      blocks.push({ kind: "paragraph", text: paragraph.join(" ") });
      paragraph = [];
    }
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      flush();
      const code: string[] = [];
      index++;
      while (index < lines.length && !lines[index]!.trim().startsWith("```")) {
        code.push(lines[index]!);
        index++;
      }
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    const heading = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (heading) {
      flush();
      blocks.push({
        kind: "heading",
        level: heading[1]!.length as 1 | 2 | 3,
        text: heading[2]!.trim(),
      });
      continue;
    }
    const item = /^(?:([-*])|(\d+)[.)])\s+(.+)$/.exec(trimmed);
    if (item) {
      flush();
      const ordered = item[2] !== undefined;
      const last = blocks.at(-1);
      if (last?.kind === "list" && last.ordered === ordered) {
        last.items.push(item[3]!);
      } else {
        blocks.push({ kind: "list", ordered, items: [item[3]!] });
      }
      continue;
    }
    if (trimmed === "") {
      flush();
      continue;
    }
    // A line that follows an item, indented, continues it.
    const last = blocks.at(-1);
    if (paragraph.length === 0 && last?.kind === "list" && /^\s+/.test(line)) {
      last.items[last.items.length - 1] += ` ${trimmed}`;
      continue;
    }
    paragraph.push(trimmed);
  }
  flush();
  return blocks;
}

/** Where a link of the text may go. */
function safeHref(href: string) {
  return /^(https?:|mailto:)/i.test(href) ? href : undefined;
}

/**
 * The marks of a line: `code` first (nothing inside it is a mark), then links, bold, italic. No
 * class holds the mark that opens it, so a try ends at the next mark of its kind and a line of
 * opening marks reads in a time of its length: `[[x](…)` links `x`, as CommonMark does. The
 * address of a link may hold parentheses in pairs, one deep (`…/wiki/A_(b)`).
 */
const MARKS =
  /`([^`]+)`|\[([^[\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*|_([^_]+)_/g;

/** The marks of a line, as React nodes. */
export function inline(text: string, key = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let count = 0;
  for (const match of text.matchAll(MARKS)) {
    if (match.index > last) {
      out.push(text.slice(last, match.index));
    }
    const id = `${key}-${count++}`;
    const element = match[2] !== undefined ? elementOf(match[3]!) : undefined;
    if (match[1] !== undefined) {
      out.push(
        <code key={id} className={inlineCode}>
          {match[1]}
        </code>,
      );
    } else if (element) {
      const { icon: Icon, word, name } = element;
      // Its kind said with its name, to a screen reader too. Code, with the icon of its kind: it
      // leads nowhere, and only a link looks like one. Its name as it is: no mark in it, an
      // underscore stays one.
      out.push(
        <span
          key={id}
          title={`${word} ${name}`}
          className={cn(inlineCode, "[overflow-wrap:anywhere]")}
        >
          <Icon aria-hidden className="mr-1 inline size-3 align-[-0.1em]" />
          <span className="sr-only">{word} </span>
          {match[2]}
        </span>,
      );
    } else if (match[2] !== undefined) {
      const href = safeHref(match[3]!);
      out.push(
        href ? (
          <a
            key={id}
            href={href}
            target="_blank"
            rel="noreferrer noopener"
            className={sentenceLink}
          >
            {inline(match[2], id)}
          </a>
        ) : (
          <span key={id}>{inline(match[2], id)}</span>
        ),
      );
    } else if (match[4] !== undefined) {
      out.push(<strong key={id}>{inline(match[4], id)}</strong>);
    } else {
      out.push(<em key={id}>{inline(match[5] ?? match[6]!, id)}</em>);
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) {
    out.push(text.slice(last));
  }
  return out;
}

/**
 * The documentation written for a workflow or a route. Its headings sit under the one of its
 * section: # is a heading of level `level`, ## the next, ### the one after; a # at h3 or above is
 * larger than the text, the others are its size, in bold. Drawn again only when its text changes,
 * not at each read of the page that holds it.
 */
export const Markdown = memo(function Markdown({
  source,
  level = 3,
}: {
  source: string;
  /** The level of a # in the page. */
  level?: 2 | 3 | 4;
}) {
  return (
    <div className="flex max-w-prose flex-col gap-3 text-sm leading-relaxed">
      {blocksOf(source).map((block, index) => {
        const key = `b${index}`;
        switch (block.kind) {
          case "heading": {
            const rank = Math.min(6, level + block.level - 1);
            const Tag = `h${rank}` as "h3";
            return (
              <Tag
                key={key}
                // A # is larger than the text, at h3 or above only: never larger than the visible
                // h2s of a workflow's page (text-base), and not under a route's h3 of the text's
                // size. In the editor's preview, it comes under « Aperçu », a smaller label.
                className={cn("font-semibold", block.level === 1 && rank <= 3 && "text-base")}
              >
                {inline(block.text, key)}
              </Tag>
            );
          }
          case "paragraph":
            return <p key={key}>{inline(block.text, key)}</p>;
          case "list": {
            const List = block.ordered ? "ol" : "ul";
            return (
              <List
                key={key}
                className={cn(
                  "flex flex-col gap-1 pl-5",
                  block.ordered ? "list-decimal" : "list-disc",
                )}
              >
                {block.items.map((item, at) => (
                  <li key={`${key}-${at}`}>{inline(item, `${key}-${at}`)}</li>
                ))}
              </List>
            );
          }
          case "code":
            return (
              <pre
                key={key}
                className="overflow-x-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs"
                data-scroll=""
              >
                {block.text}
              </pre>
            );
        }
      })}
    </div>
  );
});
