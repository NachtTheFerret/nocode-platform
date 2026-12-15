// The sentences of the index: English by itself, another language when the console gives it.
import { afterEach, describe, expect, it } from "vitest";

import { checkNewModule, editWorkflow, readFile } from "./index";
import { inEnglish, said, say, speakWith } from "./say";

describe("the sentences of the index", () => {
  afterEach(() => speakWith(inEnglish));

  it("are in English, their values in them", () => {
    expect(say("file.importsName", { name: "Step" })).toBe(
      "This file already has a name Step, imported from elsewhere.",
    );
  });

  it("are said by the console once it speaks, the refusals with them, in the language of the moment", () => {
    expect(checkNewModule("src")).toMatch(/^A module is created in a folder/);
    speakWith((key, values) => `${key} ${JSON.stringify(values ?? {})}`);
    expect(checkNewModule("src")).toBe("create.modulePlace {}");
    expect(editWorkflow("a.workflow.ts", "", { kind: "remove", at: 0 })).toHaveProperty("refused");
  });

  it("are given by the server with their key, and in English whatever the console speaks", () => {
    speakWith(() => "autre chose");
    expect(said("change.step.removed", { name: "label" })).toEqual({
      key: "change.step.removed",
      values: { name: "label" },
      message: "step label removed",
    });
    expect(readFile("apps/api/src/a.event.ts", "export {};").problems).toMatchObject([
      { key: "problem.noEvent", message: "This .event.ts file declares no event (defineEvent)." },
    ]);
  });
});
