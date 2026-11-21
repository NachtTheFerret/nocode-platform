import { PLACE_COLORS, PLACE_ICONS, type PlaceColor, type PlaceIcon } from "@repo/schemas";
import { Ban } from "lucide-react";
import { type ReactNode, useId } from "react";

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

/** « Aucune », the first option of each picker. */
const NONE = {
  key: null,
  label: "Aucune",
  look: <Ban aria-hidden className="size-4 text-muted-foreground" />,
};

/** A group of radios: « Aucune », then `options`, each with its name said, never only drawn. */
function Picker<Key extends string>({
  legend,
  name,
  value,
  options,
  onChange,
}: {
  legend: string;
  /** The name of its radios. */
  name: string;
  value: Key | null;
  options: { key: Key; label: string; look: ReactNode }[];
  onChange: (value: Key | null) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-1.5">
        {[NONE, ...options].map(({ key, label, look }) => (
          <label key={key ?? ""} className={option} title={label}>
            <input
              type="radio"
              name={name}
              className={radio}
              checked={value === key}
              onChange={() => onChange(key)}
            />
            {look}
            <span className="sr-only">{label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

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
      <Picker
        legend={`Couleur ${what}`}
        name={`${id}-color`}
        value={color}
        options={PLACE_COLORS.map((key) => ({
          key,
          label: PLACE_COLOR[key].label,
          look: <span aria-hidden className={cn("size-4 rounded-full", PLACE_COLOR[key].swatch)} />,
        }))}
        onChange={(value) => onChange({ icon, color: value })}
      />
      <Picker
        legend={`Icône ${what}`}
        name={`${id}-icon`}
        value={icon}
        options={PLACE_ICONS.map((key) => {
          const Icon = PLACE_ICON[key].icon;
          return {
            key,
            label: PLACE_ICON[key].label,
            look: <Icon aria-hidden className={cn("size-4", tone)} />,
          };
        })}
        onChange={(value) => onChange({ icon: value, color })}
      />
    </div>
  );
}
