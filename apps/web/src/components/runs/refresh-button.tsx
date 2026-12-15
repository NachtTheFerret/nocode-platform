import { useIsFetching } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { IconButton } from "#src/components/ui/icon-button";
import { KEYMAP, useShortcut } from "#src/lib/keymap";
import { cn } from "#src/lib/utils";

/**
 * Reads the list again, from its button or with R. Its icon turns for a read the viewer asked for,
 * never for a live one, and stops at the end of a turn once the read is done: no twitch at rest.
 * Whether the read of `queryKey` is on its way is its own to watch: the page around it does not
 * render on each read that changes nothing.
 */
export function RefreshButton({
  onRefresh,
  queryKey,
}: {
  onRefresh: () => unknown;
  queryKey: readonly unknown[];
}) {
  const { t } = useTranslation("runs");
  const fetching = useIsFetching({ queryKey }) > 0;
  const [turning, setTurning] = useState(false);
  const refresh = () => {
    // With less motion asked for, it does not turn: nothing would end the turn.
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setTurning(true);
    }
    void onRefresh();
  };
  useShortcut(KEYMAP.refresh, refresh);
  return (
    <IconButton size="icon-sm" label={t("refresh")} shortcut="refresh" onClick={refresh}>
      <RefreshCw
        aria-hidden
        className={cn(turning && "motion-safe:animate-turn")}
        onAnimationIteration={() => !fetching && setTurning(false)}
      />
    </IconButton>
  );
}
