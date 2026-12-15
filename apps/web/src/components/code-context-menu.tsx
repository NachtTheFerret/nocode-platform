import { ContextMenu } from "@base-ui/react/context-menu";
import {
  ClipboardPaste,
  Copy,
  Crosshair,
  ListTree,
  PanelRightOpen,
  PencilLine,
  Scissors,
  WandSparkles,
} from "lucide-react";
import { type ReactNode, type RefObject, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { CodeCommand, FileEditorHandle } from "#src/components/file-editor";
import { menuItem } from "#src/components/ui/menu";
import { Separator } from "#src/components/ui/separator";
import { keyLabel, KEYMAP } from "#src/lib/keymap";
import { cn } from "#src/lib/utils";

// The menu of a right click in the code (F-code-outils): the commands of TypeScript, the formatter,
// and the clipboard, with their keys; on a part of a workflow, its drawer first. The browser's
// own menu would offer none of them.

const SURFACE =
  "min-w-64 max-w-[calc(100vw-1rem)] rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-xl outline-none motion-popup origin-(--transform-origin)";

const item = cn(
  menuItem,
  "data-disabled:opacity-50 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground",
);

function Item({
  icon,
  label,
  shortcut,
  disabled = false,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  shortcut?: keyof typeof KEYMAP;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <ContextMenu.Item className={item} disabled={disabled} onClick={onClick}>
      {icon}
      <span className="flex-1">{label}</span>
      {shortcut && (
        <span className="ml-6 font-mono text-xs text-muted-foreground">
          {keyLabel(KEYMAP[shortcut].keys)}
        </span>
      )}
    </ContextMenu.Item>
  );
}

/** What the menu found where it opened: the selection, and the part of the workflow there. */
interface Opened {
  selected: string;
  part: boolean;
}

export function CodeContextMenu({
  editor,
  readOnly,
  named,
  formats,
  partAtCaret,
  onCommand,
  onOpenPart,
  onNotice,
  children,
}: {
  editor: RefObject<FileEditorHandle | null>;
  /** Nothing is written in the file: no cut, paste, rename or format. */
  readOnly: boolean;
  /** Whether TypeScript reads the file: its names have a definition, references, a rename. */
  named: boolean;
  /** Whether the formatter of the project formats the file. */
  formats: boolean;
  /** Whether the caret is in a part of a workflow, which has a drawer. */
  partAtCaret: () => boolean;
  onCommand: (command: CodeCommand) => void;
  /** Opens the drawer of the part at the caret. */
  onOpenPart: () => void;
  /** Says why the clipboard did nothing. */
  onNotice: (notice: string) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation(["editor", "common"]);
  const [opened, setOpened] = useState<Opened>({ selected: "", part: false });
  const area = useRef<HTMLDivElement>(null);
  const code = () => area.current?.querySelector<HTMLElement>(".cm-content") ?? null;
  const clipboard = (work: Promise<unknown>, refused: string) =>
    void work.catch(() => onNotice(refused));
  return (
    <ContextMenu.Root
      onOpenChange={(open) => {
        // Read as it opens: the editor moved its caret where the click was.
        if (open) {
          setOpened({ selected: editor.current?.selected() ?? "", part: partAtCaret() });
        }
      }}
    >
      <ContextMenu.Trigger ref={area} className="h-full min-h-0">
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner collisionPadding={8} className="z-50">
          <ContextMenu.Popup
            aria-label={t("code.actions")}
            className={SURFACE}
            // Closed, the code has the focus again, its caret where it was.
            finalFocus={() => code()}
          >
            {opened.part && (
              <>
                <Item
                  icon={<PanelRightOpen aria-hidden />}
                  label={t("code.openInDrawer")}
                  onClick={onOpenPart}
                />
                <Separator className="my-1" />
              </>
            )}
            <Item
              icon={<Crosshair aria-hidden />}
              label={t("code.definition")}
              shortcut="definition"
              disabled={!named}
              onClick={() => onCommand("definition")}
            />
            <Item
              icon={<ListTree aria-hidden />}
              label={t("code.references")}
              shortcut="references"
              disabled={!named}
              onClick={() => onCommand("references")}
            />
            <Item
              icon={<PencilLine aria-hidden />}
              label={t("code.rename")}
              shortcut="rename"
              disabled={readOnly || !named}
              onClick={() => onCommand("rename")}
            />
            <Item
              icon={<WandSparkles aria-hidden />}
              label={t("code.format")}
              shortcut="format"
              disabled={readOnly || !formats}
              onClick={() => onCommand("format")}
            />
            <Separator className="my-1" />
            <Item
              icon={<Scissors aria-hidden />}
              label={t("common:actions.cut")}
              shortcut="cut"
              disabled={readOnly || opened.selected === ""}
              onClick={() =>
                clipboard(
                  navigator.clipboard
                    .writeText(opened.selected)
                    .then(() => editor.current?.deleteSelection()),
                  t("code.cutRefused"),
                )
              }
            />
            <Item
              icon={<Copy aria-hidden />}
              label={t("common:actions.copy")}
              shortcut="copyCode"
              disabled={opened.selected === ""}
              onClick={() =>
                clipboard(navigator.clipboard.writeText(opened.selected), t("code.copyRefused"))
              }
            />
            <Item
              icon={<ClipboardPaste aria-hidden />}
              label={t("common:actions.paste")}
              shortcut="paste"
              disabled={readOnly}
              onClick={() =>
                clipboard(
                  navigator.clipboard.readText().then((text) => editor.current?.insert(text)),
                  t("code.pasteRefused"),
                )
              }
            />
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
