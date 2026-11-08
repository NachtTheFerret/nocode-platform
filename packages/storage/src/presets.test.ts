import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

import { IMAGE_WIDTHS } from "@repo/files";
import { expect, it } from "vitest";

// imgproxy only serves its presets: the widths of @repo/files must be the ones Docker defines.
const file = join(import.meta.dirname, "..", "..", "..", "docker", "imgproxy.env");

it("defines one imgproxy preset per width of @repo/files", () => {
  const { IMGPROXY_PRESETS } = parseEnv(readFileSync(file, "utf8"));
  expect(IMGPROXY_PRESETS?.split(",")).toEqual(
    IMAGE_WIDTHS.map((width) => `w${width}=rs:fit:${width}:0`),
  );
});
