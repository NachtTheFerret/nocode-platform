import { inputOf, type IndexedWorkflow, type SchemaShape, turnFields } from "@repo/element-index";
import { useTranslation } from "react-i18next";

import { ChoiceSelect, InCode } from "#src/components/organigram/part-settings";

/** The file of the engine that has its runs go one at a time: a project made before has none. */
export const TURNS_FILE = "packages/workflow/src/turns.ts";

/**
 * Whether the runs of a workflow go one at a time (ADR 0031, K19): all of them, or by the value of
 * a field of its input.
 */
export function OneAtATime({
  workflow,
  eventSchema,
  engineKnows,
  disabled,
  onChoose,
}: {
  workflow: IndexedWorkflow;
  /** The schema of the event that starts it, its input then. */
  eventSchema: SchemaShape | undefined;
  /** Whether the engine of the project has the setting; undefined while it is not known. */
  engineKnows: boolean | undefined;
  disabled: boolean;
  onChoose: (oneAtATime: boolean | string) => Promise<string | undefined>;
}) {
  const { t } = useTranslation("workflows");
  const inCode = workflow.asCode?.oneAtATime;
  if (inCode !== undefined) {
    return <InCode code={inCode} then={t("oneAtATime.inCode")} />;
  }
  const chosen = workflow.oneAtATime ?? false;
  // What the code says stays, whatever the engine: it can be taken off.
  const tooOld = engineKnows === false && chosen === false;
  const labelOf = (choice: boolean | string) =>
    choice === false
      ? t("oneAtATime.together")
      : choice === true
        ? t("oneAtATime.whole")
        : t("oneAtATime.byField", { field: choice });
  const input = inputOf(workflow, [
    {
      kind: "event",
      path: "",
      ...(workflow.trigger.type === "event" && workflow.trigger.event !== undefined
        ? { name: workflow.trigger.event }
        : {}),
      ...(eventSchema ? { schema: eventSchema } : {}),
    },
  ]);
  const choices: (boolean | string)[] = [false, ...turnFields(input), true];
  return (
    <div className="flex flex-col gap-1.5">
      <ChoiceSelect
        label={t("oneAtATime.label")}
        value={labelOf(chosen)}
        options={choices.map(labelOf)}
        disabled={disabled || tooOld}
        className="w-80 max-w-full"
        onChoose={async (label) => {
          const choice = choices.find((each) => labelOf(each) === label);
          return choice === undefined ? undefined : onChoose(choice);
        }}
      />
      <p className="text-xs text-muted-foreground">
        {t(tooOld ? "oneAtATime.engineTooOld" : "oneAtATime.hint")}
      </p>
    </div>
  );
}
