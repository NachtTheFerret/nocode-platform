import { describe, expect, it } from "vitest";

import { formatBytes, uploadProblem } from "./index";
// feature:images
import { imageSrcSet } from "./index";
// end feature:images

// feature:images
const id = "0b6e4c1a-7f3d-4e2b-9a8c-5d1f2e3a4b6c";

describe("image URLs", () => {
  it("stops the srcset at the original width", () => {
    expect(imageSrcSet("/img", id, 1000)).toBe(
      [
        `/img/_/w320/plain/${id} 320w`,
        `/img/_/w640/plain/${id} 640w`,
        `/img/_/w960/plain/${id} 960w`,
      ].join(", "),
    );
  });

  it("keeps the smallest preset for a small image, at its real width", () => {
    expect(imageSrcSet("/img", id, 200)).toBe(`/img/_/w320/plain/${id} 200w`);
  });
});
// end feature:images

describe("formatBytes", () => {
  it("takes the next unit at the edge, never 1024.0 of one", () => {
    expect(formatBytes(1048575)).toBe("1.0 MB");
  });

  it("picks a readable unit", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(10 * 1024 * 1024)).toBe("10.0 MB");
  });
});

describe("uploadProblem", () => {
  it("knows an image by its extension when the browser gives no type", () => {
    expect(uploadProblem({ name: "photo.PNG", size: 1000, type: "" })).toBeUndefined();
  });

  it("lets through the accepted types within their limits", () => {
    expect(uploadProblem({ name: "photo.jpg", size: 1024, type: "image/jpeg" })).toBeUndefined();
    expect(
      uploadProblem({ name: "Report.PDF", size: 20e6, type: "application/pdf" }),
    ).toBeUndefined();
  });

  it("names the problem of a refused file", () => {
    expect(uploadProblem({ name: "setup.exe", size: 10, type: "application/x-msdownload" })).toBe(
      "This type of file is not accepted",
    );
    expect(uploadProblem({ name: "photo.png", size: 11 * 1024 * 1024, type: "image/png" })).toBe(
      "The file is larger than 10.0 MB",
    );
  });
});
