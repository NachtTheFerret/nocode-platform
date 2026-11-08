import { posix } from "node:path";

import { extensionsOf } from "@repo/files";

/**
 * Keeps the name only: no path, no control characters (bidirectional ones included, which would
 * show "invoice\u202Egpj.zip" as "invoicepiz.jpg"), an extension of the type detected from the
 * content (a ZIP named `report.cmd` becomes `report.zip`), a bounded length.
 */
export function cleanFilename(filename: string, contentType: string) {
  // posix: the same name on every system (win32 takes "a:b.pdf" for a drive).
  const base = posix
    .basename(filename.replaceAll("\\", "/"))
    // oxlint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
  // "../" leaves "..", which names a folder, not a file.
  const name = base === "" || base === "." || base === ".." ? "file" : base;
  const extensions = extensionsOf(contentType);
  const extension = posix.extname(name);
  const typed = extensions.includes(extension.toLowerCase())
    ? name
    : `${name.slice(0, name.length - extension.length)}${extensions[0] ?? ""}`;
  // By characters: a cut by UTF-16 units could split an emoji.
  return Array.from(typed).slice(-255).join("");
}
