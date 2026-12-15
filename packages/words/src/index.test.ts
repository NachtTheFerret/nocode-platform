import { describe, expect, it } from "vitest";

import { voiceOf } from "./index";

const ENGLISH = {
  step: {
    gone: "The step {{name}} is gone.",
    left_one: "One step left",
    left_other: "{{count}} steps left",
  },
};

describe("the words of a package", () => {
  it("are said in English, their values in them, one or several", () => {
    const { say } = voiceOf(ENGLISH);
    expect(say("step.gone", { name: "label" })).toBe("The step label is gone.");
    expect(say("step.left", { count: 1 })).toBe("One step left");
    expect(say("step.left", { count: 3 })).toBe("3 steps left");
  });

  it("show a value nobody gave, rather than nothing", () => {
    expect(voiceOf(ENGLISH).say("step.gone")).toBe("The step {{name}} is gone.");
  });

  it("are said by another once it speaks, the English still at hand", () => {
    const { say, inEnglish, speakWith } = voiceOf(ENGLISH);
    speakWith((key, values) => `${key}:${values?.name}`);
    expect(say("step.gone", { name: "label" })).toBe("step.gone:label");
    expect(inEnglish("step.gone", { name: "label" })).toBe("The step label is gone.");
  });
});
