import { Pause, Radio } from "lucide-react";

import { Button } from "#src/components/ui/button";
import { type Preferences, setPreferences, usePreference } from "#src/lib/preferences";
import { cn } from "#src/lib/utils";

type Pace = Exclude<Preferences["live"], 0>;

/**
 * The pace the live mode had when the viewer stopped it: started again, it takes it back. For the
 * time the tab is open; the preferences keep only the current pace.
 */
let resume: Pace = 5;

/**
 * Starts or stops the live mode of the list, at its pace. In the header from a tablet, beside the
 * heading on a phone. `reading`: whether this page is read live now (only the first page is).
 */
export function LiveToggle({ reading, className }: { reading: boolean; className?: string }) {
  const pace = usePreference((preferences) => preferences.live);
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-pressed={pace > 0}
      title={
        pace > 0
          ? `Relue toutes les ${pace} s : cliquer pour arrêter`
          : `Arrêté : cliquer pour relire toutes les ${resume} s`
      }
      onClick={() => {
        if (pace > 0) {
          resume = pace as Pace;
        }
        setPreferences({ live: pace > 0 ? 0 : resume });
      }}
      className={cn(reading && "text-status-completed", className)}
    >
      {pace > 0 ? <Radio aria-hidden /> : <Pause aria-hidden />}
      {pace > 0 ? `Direct · ${pace} s` : "Direct arrêté"}
    </Button>
  );
}
