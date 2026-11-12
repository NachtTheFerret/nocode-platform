import { PLACE_COLORS, PLACE_ICONS, type PlaceColor, type PlaceIcon } from "@repo/schemas";
import { Ban } from "lucide-react";
import { useId } from "react";

import { PLACE_COLOR, PLACE_ICON } from "#src/lib/appearance";
import { cn } from "#src/lib/utils";

/**
 * The radio of an option, unseen over the whole of it: a click anywhere on it chooses, and what
 * has the focus is as large as what shows it.
 */
const radio = "absolute inset-0 cursor-pointer opacity-0";

/** An option of a picker: its radio, and what it looks like; the ring of the focus on it. */
const option =
  "hit-area relative grid size-8 cursor-pointer place-items-center rounded-md border has-checked:border-foreground has-checked:inset-ring-1 has-checked:inset-ring-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring pointer-coarse:size-11";

/**
 * The icon and the colour of a project or an environment: two groups of radios, each with
 * « Aucune » first. Their names are said, never only drawn.
 */
export function AppearanceFields({
  icon,
  color,
  onChange,
  what,
}: {
  icon: PlaceIcon | null;
  color: PlaceColor | null;
  onChange: (value: { icon: PlaceIcon | null; color: PlaceColor | null }) => void;
  /** « du projet », « de l'environnement »: in the names of the groups. */
  what: string;
}) {
  const id = useId();
  const tone = color ? PLACE_COLOR[color].text : "text-foreground";
  return (
    <div className="flex flex-col gap-4">
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">Couleur {what}</legend>
        <div className="flex flex-wrap gap-1.5">
          <label className={option} title="Aucune">
            <input
              type="radio"
              name={`${id}-color`}
              className={radio}
              checked={color === null}
              onChange={() => onChange({ icon, color: null })}
            />
            <Ban aria-hidden className="size-4 text-muted-foreground" />
            <span className="sr-only">Aucune</span>
          </label>
          {PLACE_COLORS.map((key) => (
            <label key={key} className={option} title={PLACE_COLOR[key].label}>
              <input
                type="radio"
                name={`${id}-color`}
                className={radio}
                checked={color === key}
                onChange={() => onChange({ icon, color: key })}
              />
              <span aria-hidden className={cn("size-4 rounded-full", PLACE_COLOR[key].swatch)} />
              <span className="sr-only">{PLACE_COLOR[key].label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">Icône {what}</legend>
        <div className="flex flex-wrap gap-1.5">
          <label className={option} title="Aucune">
            <input
              type="radio"
              name={`${id}-icon`}
              className={radio}
              checked={icon === null}
              onChange={() => onChange({ icon: null, color })}
            />
            <Ban aria-hidden className="size-4 text-muted-foreground" />
            <span className="sr-only">Aucune</span>
          </label>
          {PLACE_ICONS.map((key) => {
            const Icon = PLACE_ICON[key].icon;
            return (
              <label key={key} className={option} title={PLACE_ICON[key].label}>
                <input
                  type="radio"
                  name={`${id}-icon`}
                  className={radio}
                  checked={icon === key}
                  onChange={() => onChange({ icon: key, color })}
                />
                <Icon aria-hidden className={cn("size-4", tone)} />
                <span className="sr-only">{PLACE_ICON[key].label}</span>
              </label>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}
