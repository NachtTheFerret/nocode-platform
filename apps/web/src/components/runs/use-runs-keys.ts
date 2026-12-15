import { i18n } from "#src/i18n/i18n";
import { copyAndAnnounce } from "#src/lib/clipboard";
import { KEYMAP, useShortcut } from "#src/lib/keymap";

const nothing = () => {};

/**
 * The keys of the list of runs: j and k from run to run, Escape closes the chosen one, c copies its
 * id, [ and ] turn the pages there are. Enter opens a run from its row, which has the focus, never
 * from a button or a link; R is the refresh button's.
 */
export function useRunsKeys({
  selected,
  onMove,
  onClose,
  onNewer,
  onOlder,
}: {
  selected: string | undefined;
  onMove: (by: number) => void;
  onClose: () => void;
  onNewer?: (() => void) | undefined;
  onOlder?: (() => void) | undefined;
}) {
  useShortcut(KEYMAP.next, () => onMove(1));
  useShortcut(KEYMAP.previous, () => onMove(-1));
  useShortcut(KEYMAP.close, onClose, selected !== undefined);
  useShortcut(
    KEYMAP.copy,
    async () => selected && copyAndAnnounce(selected, i18n.t("runs:copiedId")),
    selected !== undefined,
  );
  useShortcut(KEYMAP.newer, onNewer ?? nothing, onNewer !== undefined);
  useShortcut(KEYMAP.older, onOlder ?? nothing, onOlder !== undefined);
}
