import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { RunStatusLabel, RunStatusPill, StepStatusIcon } from "#src/components/status";

describe("a status the console does not know", () => {
  // A step status is any string the project sends: one may name a member of every object.
  it.each(["constructor", "__proto__", "valueOf", "hasOwnProperty", "toString"])(
    "reads as itself, « %s », instead of breaking the page",
    async (status) => {
      const screen = await render(
        <>
          <StepStatusIcon status={status} />
          <RunStatusLabel status={status} />
          <RunStatusPill status={status} />
        </>,
      );

      await expect.element(screen.getByRole("img", { name: status })).toBeVisible();
      expect(screen.getByText(status, { exact: true }).elements()).toHaveLength(2);
    },
  );
});
