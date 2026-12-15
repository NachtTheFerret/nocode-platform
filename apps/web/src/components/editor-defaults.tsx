import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Code, List, Workflow } from "lucide-react";
import { type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";

import { i18n } from "#src/i18n/i18n";
import { type Preferences, setPreferences, usePreference } from "#src/lib/preferences";

type View = Preferences["editorView"];

/** A small drawing of each view, as the switch of the editor names and draws them. */
const VIEWS: { value: View; label: string; icon: ReactNode; drawing: ReactNode }[] = [
  {
    value: "organigram",
    get label() {
      return i18n.t("projects:editorViews.organigram");
    },
    icon: <Workflow aria-hidden />,
    // A step, two branches, the step where they meet.
    drawing: (
      <>
        <rect x="45" y="4" width="30" height="12" rx="3" />
        <rect x="12" y="30" width="34" height="12" rx="3" />
        <rect x="74" y="30" width="34" height="12" rx="3" />
        <rect x="45" y="56" width="30" height="12" rx="3" />
        <path d="M60 16v6H29v8M60 22h31v8M29 42v7h31v7M91 42v7H60" fill="none" />
      </>
    ),
  },
  {
    value: "pile",
    get label() {
      return i18n.t("projects:editorViews.pile");
    },
    icon: <List aria-hidden />,
    // The steps one under the other, one inside the step before it.
    drawing: (
      <>
        <rect x="8" y="5" width="104" height="12" rx="3" />
        <rect x="8" y="21" width="104" height="12" rx="3" />
        <rect x="22" y="37" width="90" height="12" rx="3" />
        <rect x="8" y="53" width="104" height="12" rx="3" />
      </>
    ),
  },
  {
    value: "code",
    get label() {
      return i18n.t("projects:editorViews.code");
    },
    icon: <Code aria-hidden />,
    // Lines of code, indented.
    drawing: (
      <path
        d="M10 9h46M10 21h20M22 33h64M22 45h40M34 57h52M10 69h12"
        fill="none"
        strokeLinecap="round"
        strokeWidth="4"
      />
    ),
  },
];

/**
 * The view a workflow opens in, chosen on cards that draw each view (V2-reglages). It is the
 * preference of this browser that the switch of the editor keeps (ADR 0019): a view chosen there
 * changes it too, and it holds for every project.
 */
export function EditorDefaults() {
  const { t } = useTranslation("projects");
  const id = useId();
  const view = usePreference((preferences) => preferences.editorView);
  return (
    <section
      aria-labelledby={`${id}-view`}
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
    >
      <h2 id={`${id}-view`} className="text-base font-semibold">
        {t("editorViews.title")}
      </h2>
      <RadioGroup
        value={view}
        onValueChange={(next) => setPreferences({ editorView: next as View })}
        aria-labelledby={`${id}-view`}
        aria-describedby={`${id}-where`}
        className="grid gap-3 @lg/page:grid-cols-3"
      >
        {VIEWS.map((option) => (
          <Radio.Root
            key={option.value}
            value={option.value}
            className="group flex cursor-pointer flex-col gap-2 rounded-lg border bg-background p-3 transition-colors duration-fast outline-none hover:border-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-checked:border-primary data-checked:hover:border-primary forced-colors:data-checked:border-[Highlight]"
          >
            <svg
              aria-hidden
              viewBox="0 0 120 72"
              className="h-18 w-full fill-muted stroke-muted-foreground stroke-[1.5] group-data-checked:stroke-primary"
            >
              {option.drawing}
            </svg>
            <span className="flex items-center gap-2 text-sm font-medium [&_svg]:size-3.5 [&_svg]:text-muted-foreground group-data-checked:[&_svg]:text-primary">
              {option.icon}
              {option.label}
            </span>
          </Radio.Root>
        ))}
      </RadioGroup>
      <p id={`${id}-where`} className="text-sm text-muted-foreground">
        {t("editorViews.hint")}
      </p>
    </section>
  );
}
