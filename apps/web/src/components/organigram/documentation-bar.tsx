import { Menu } from "@base-ui/react/menu";
import { Toolbar } from "@base-ui/react/toolbar";
import { Globe, Link2, Search } from "lucide-react";
import { type RefObject, useCallback, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ELEMENT_LINKS, elementHref, type LinkTargets } from "#src/components/element-links";
import { buttonVariants } from "#src/components/ui/button";
import { MenuPopup, MenuRoot, menuItem } from "#src/components/ui/menu";
import { Status } from "#src/components/ui/status";
import { i18n } from "#src/i18n/i18n";

// The parts of the documentation's bar: its buttons, and the menu « Lien ».

/** The address a link to the web starts with, chosen for the viewer to type over. */
export const WEB = "https://";

/** A button of the bar: an icon, named by `label`, for a screen reader and a tooltip. */
export function FormatButton({
  label,
  ...props
}: Omit<Toolbar.Button.Props, "className" | "aria-label" | "title"> & { label: string }) {
  return (
    <Toolbar.Button
      aria-label={label}
      title={label}
      className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
      {...props}
    />
  );
}

export function BarSeparator() {
  return <Toolbar.Separator className="mx-1 h-4 w-px bg-border" />;
}

const GROUP_LABEL =
  "px-2 pt-2 pb-1 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase";

/** The row of a link to the web, which the search of elements keeps whatever is typed. */
const webRow = () => i18n.t("parts:links.web");

/** What the search of « Lien » finds a row of an element by: its name, then what tells it apart. */
const rowLabel = (name: string, hint: string | undefined) =>
  hint === undefined ? name : `${name}\n${hint}`;

/**
 * The menu « Lien »: an element of the project, found in a search at its top by its name or by
 * what its row says beside it (a workflow's name, a route's workflow), or an address of the web,
 * in sight under them whatever is typed. What is typed in the search keeps the rows that hold it,
 * in their name or in what tells them apart, not across the two; the first of them is chosen, or
 * « Adresse web… » when no element holds it. The arrows move among them, Entrée puts the link of
 * the one chosen in, Échap closes the menu, Tab leaves it. Closed, it gives the focus back to the
 * source, the caret after the link put in.
 */
export function LinkMenu({
  targets,
  field,
  onLink,
  onOpenChange,
}: {
  targets: LinkTargets;
  /** Where the focus goes back once the menu closes. */
  field: RefObject<HTMLTextAreaElement | null>;
  onLink: (label: string, href: string) => void;
  /** Opened, or closed with a link put in or not. */
  onOpenChange: (open: boolean, linked: boolean) => void;
}) {
  const { t } = useTranslation("parts");
  const headingId = useId();
  // A link put in. Set in the row's click, before Base UI closes the menu (after the row's own
  // handler) and before the link goes in, which may close it as it takes the focus.
  const chosen = useRef(false);
  const pick = (label: string, href: string) => {
    chosen.current = true;
    onLink(label, href);
  };
  // The search, given back empty as the menu closes.
  const [query, setQuery] = useState("");
  // Base UI's own match: case, accents and punctuation aside, a space too. Each part of a row on
  // its own, so that the end of a slug and the start of its name (« order P… ») never make one.
  const { contains } = Menu.useFilter();
  const matches = useCallback(
    (text: string, search: string) => text.split("\n").some((part) => contains(part, search)),
    [contains],
  );
  const filter = useCallback(
    (text: string, search: string) => text === webRow() || matches(text, search),
    [matches],
  );
  const search = query.trim();
  const none =
    search !== "" &&
    !targets.some(({ items }) =>
      items.some(({ name, hint }) => matches(rowLabel(name, hint), search)),
    );
  return (
    <Menu.FilterProvider autoHighlight value={query} onValueChange={setQuery} filter={filter}>
      <MenuRoot
        onOpenChange={(open) => {
          if (open) chosen.current = false;
          onOpenChange(open, chosen.current);
        }}
      >
        <FormatButton label={t("links.link")} render={<Menu.Trigger />}>
          <Link2 aria-hidden />
        </FormatButton>
        <MenuPopup className="flex w-80 flex-col" finalFocus={() => field.current}>
          <p id={headingId} className={GROUP_LABEL}>
            {t("links.toElement")}
          </p>
          <div className="relative mx-1 mb-1">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Menu.Input
              aria-label={t("links.search")}
              aria-describedby={headingId}
              // Short enough for the field: its label, and the heading above it, say the rest.
              placeholder={t("links.searchHint")}
              className="h-8 w-full rounded-md border border-input bg-transparent pr-2 pl-7 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
            />
          </div>
          {/* No element holds what is typed; « Adresse web… » stays. */}
          <Status>
            {none && <p className="px-2 py-1.5 text-xs text-muted-foreground">{t("links.none")}</p>}
          </Status>
          {/* The list scrolls, its groups its own rows (a menu holds no other); « Adresse web… »
              stays in sight at its bottom. Base UI makes it no stop of Tab, which leaves the menu:
              the arrows move among its rows, and scroll the one chosen into sight. A row of an
              element keeps a margin as high as that last row, and comes above it; that last row
              has none, in sight already, and scrolls nothing. Above it, a row keeps a margin as
              high as the label of its group: the first row of a group brings its label into sight
              (Home, or back up to the top). */}
          <Menu.List className="max-h-80 overflow-x-hidden overflow-y-auto overscroll-contain">
            {targets.map(({ kind, items }) => {
              const { icon: Icon, group } = ELEMENT_LINKS[kind];
              return (
                <Menu.Group key={kind}>
                  <Menu.GroupLabel className={GROUP_LABEL}>{group}</Menu.GroupLabel>
                  {items.map(({ name, hint }) => {
                    const href = elementHref(kind, name);
                    return (
                      <Menu.Item
                        key={href}
                        // Found by what its row says: its name, and what tells it apart.
                        label={rowLabel(name, hint)}
                        className={`${menuItem} scroll-mt-7 scroll-mb-10 pointer-coarse:scroll-mb-13`}
                        onClick={() => pick(name, href)}
                      >
                        <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 truncate font-mono text-xs" title={name}>
                          {name}
                        </span>
                        {hint && (
                          // The name keeps its width; the hint takes what is left, a few letters
                          // of it at least, the rest in its tooltip.
                          <span
                            className="min-w-16 flex-1 truncate text-right text-xs text-muted-foreground"
                            title={hint}
                          >
                            {hint}
                          </span>
                        )}
                      </Menu.Item>
                    );
                  })}
                </Menu.Group>
              );
            })}
            <Menu.Group className="sticky bottom-0 mt-1 border-t bg-popover pt-1">
              <Menu.Item
                label={webRow()}
                className={menuItem}
                onClick={() => pick(t("links.text"), WEB)}
              >
                <Globe aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                {webRow()}
              </Menu.Item>
            </Menu.Group>
          </Menu.List>
        </MenuPopup>
      </MenuRoot>
    </Menu.FilterProvider>
  );
}
