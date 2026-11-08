import { describe, expect, it } from "vitest";

import { cleanFilename } from "#src/files/clean-filename";

// The name comes from the client: it ends up in a Content-Disposition header, and on the disk
// of whoever downloads the file.
describe("cleanFilename", () => {
  it("keeps a plain name, accents included", () => {
    expect(cleanFilename("Photo de l'été.png", "image/png")).toBe("Photo de l'été.png");
  });

  it.each([
    ["a Unix path", "../../etc/passwd.png"],
    ["a Windows path", String.raw`C:\Users\ada\passwd.png`],
  ])("drops %s", (_name, filename) => {
    expect(cleanFilename(filename, "image/png")).toBe("passwd.png");
  });

  it("cuts a long name on whole characters, never in an emoji", () => {
    expect(cleanFilename(`${"😀".repeat(200)}.png`, "image/png").isWellFormed()).toBe(true);
  });

  it("drops line breaks and other control characters", () => {
    expect(cleanFilename("report\r\nSet-Cookie: x\u0000.pdf", "application/pdf")).toBe(
      "reportSet-Cookie: x.pdf",
    );
  });

  it("drops the characters that turn the text around, which would show another extension", () => {
    expect(cleanFilename("invoice\u202Egpj.zip", "application/zip")).toBe("invoicegpj.zip");
  });

  it("keeps the last 255 characters, so the extension stays", () => {
    const cleaned = cleanFilename(`${"a".repeat(300)}.pdf`, "application/pdf");
    expect(cleaned).toHaveLength(255);
    expect(cleaned.endsWith(".pdf")).toBe(true);
  });

  it.each([
    ["an empty name", ""],
    ["a name of control characters", "\r\n\t"],
    ["a path to the parent folder", "../"],
  ])("falls back to “file” for %s", (_name, filename) => {
    expect(cleanFilename(filename, "application/pdf")).toBe("file.pdf");
  });

  // The type comes from the content: a name that says otherwise would mislead the system that
  // opens the download.
  it.each([
    ["replaces an extension of another type", "report.cmd", "application/zip", "report.zip"],
    ["adds the extension of the type", "scan", "application/pdf", "scan.pdf"],
    ["keeps any extension of the type", "photo.JPEG", "image/jpeg", "photo.JPEG"],
    ["keeps the extension of a text", "notes.md", "text/markdown; charset=utf-8", "notes.md"],
  ])("%s", (_name, filename, contentType, expected) => {
    expect(cleanFilename(filename, contentType)).toBe(expected);
  });
});
