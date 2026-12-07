import { createFileRoute } from "@tanstack/react-router";
import { RotateCcw } from "lucide-react";
import { cloneElement, isValidElement, type ReactNode, useId } from "react";

import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { Button } from "#src/components/ui/button";
import { Input } from "#src/components/ui/input";
import { Segmented } from "#src/components/ui/segmented";
import {
  type Preferences,
  resetPreferences,
  setPreferences,
  usePreferences,
} from "#src/lib/preferences";
import { describe, useNow } from "#src/lib/time";

export const Route = createFileRoute("/settings/")({
  component: SettingsPage,
});

function SettingsPage() {
  const preferences = usePreferences();
  const set =
    <Key extends keyof Preferences>(key: Key) =>
    (value: Preferences[Key]) =>
      setPreferences({ [key]: value });
  const now = useNow();
  const sample = new Date(now - 3 * 60_000).toISOString();

  return (
    <>
      <PageTitle parts={["Réglages"]} />
      <PageHeader crumbs={[{ label: "Réglages" }]} />
      <PageBody width="narrow" className="gap-6">
        {/* The button at the end of the line of the title; at the start of its own when it goes
            under it: the note grows to push it, which no margin does once it has wrapped. */}
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-2">
          <PageHeading>Réglages</PageHeading>
          <span className="grow text-sm text-muted-foreground">Gardés dans ce navigateur.</span>
          <Button variant="outline" size="sm" onClick={() => resetPreferences()}>
            <RotateCcw aria-hidden /> Tout réinitialiser
          </Button>
        </div>

        <Section title="Affichage">
          <Setting label="Thème">
            <Segmented
              label="Thème"
              value={preferences.theme}
              onChange={set("theme")}
              options={[
                { value: "dark", label: "Sombre" },
                { value: "light", label: "Clair" },
                { value: "system", label: "Système" },
              ]}
            />
          </Setting>
          <Setting label="Densité des tableaux">
            <Segmented
              label="Densité des tableaux"
              value={preferences.density}
              onChange={set("density")}
              options={[
                { value: "compact", label: "Compacte" },
                { value: "comfort", label: "Confortable" },
              ]}
            />
          </Setting>
          <Setting label="Taille du texte">
            <Segmented
              label="Taille du texte"
              value={preferences.textSize}
              onChange={set("textSize")}
              options={[
                { value: "small", label: "Petite" },
                { value: "medium", label: "Moyenne" },
                { value: "large", label: "Grande" },
              ]}
            />
          </Setting>
        </Section>

        <Section title="Dates">
          <Setting label="Format" hint={`Exemple : ${describe(sample, preferences, now).shown}`}>
            <Segmented
              label="Format des dates"
              value={preferences.dates}
              onChange={set("dates")}
              options={[
                { value: "relative", label: "Relatives" },
                { value: "absolute", label: "Absolues" },
              ]}
            />
          </Setting>
          <Setting
            label="Fuseau"
            hint={
              <>
                {/* A finger has no tooltip: what shows the exact value then. */}
                <span className="[@media(hover:none)]:hidden">
                  Au survol, une date montre toujours sa valeur exacte, locale et UTC.
                </span>
                <span className="[@media(hover:hover)]:hidden">
                  Le format « Absolues » montre chaque date exacte, dans ce fuseau.
                </span>
              </>
            }
          >
            <Segmented
              label="Fuseau des dates"
              value={preferences.timeZone}
              onChange={set("timeZone")}
              options={[
                { value: "local", label: "Local" },
                { value: "utc", label: "UTC" },
              ]}
            />
          </Setting>
        </Section>

        <Section title="Listes">
          <Setting
            label="Direct"
            hint="Tant que l'onglet est visible, la première page de runs est relue à ce rythme."
          >
            <Segmented
              label="Rythme du direct"
              value={preferences.live}
              onChange={set("live")}
              options={[
                { value: 0, label: "Arrêté" },
                { value: 2, label: "2 s" },
                { value: 5, label: "5 s" },
                { value: 10, label: "10 s" },
                { value: 30, label: "30 s" },
              ]}
            />
          </Setting>
          <Setting label="Runs par page">
            <Segmented
              label="Runs par page"
              value={preferences.pageSize}
              onChange={set("pageSize")}
              options={[
                { value: 25, label: "25" },
                { value: 50, label: "50" },
                { value: 100, label: "100" },
              ]}
            />
          </Setting>
          <Setting
            label="Colonnes"
            hint="L'ordre, la largeur, l'épinglage et les colonnes masquées des tableaux."
          >
            <Button variant="outline" size="sm" onClick={() => resetPreferences(["tables"])}>
              <RotateCcw aria-hidden /> Réinitialiser les colonnes
            </Button>
          </Setting>
        </Section>

        <Section title="Éditeur">
          <Setting
            label="Fichiers secondaires"
            hint="Dans l'explorateur : la configuration à la racine, les dossiers tooling, docker et scripts, le verrou des paquets, les migrations et les fichiers .d.ts. Masqués, le fichier ouvert et ceux qui ont un brouillon restent."
          >
            <Segmented
              label="Fichiers secondaires"
              value={preferences.secondaryFiles}
              onChange={set("secondaryFiles")}
              options={[
                { value: "normal", label: "Normaux" },
                { value: "dimmed", label: "Grisés" },
                { value: "hidden", label: "Masqués" },
              ]}
            />
          </Setting>
        </Section>

        <Section title="Commits">
          <Setting
            label="Votre nom"
            hint="Les commits de l'éditeur portent ce nom et cet e-mail, gardés dans ce navigateur jusqu'à l'arrivée des comptes."
          >
            <Input
              aria-label="Votre nom"
              value={preferences.author.name}
              autoComplete="name"
              className="w-64"
              onChange={(event) =>
                setPreferences({ author: { ...preferences.author, name: event.target.value } })
              }
            />
          </Setting>
          <Setting label="Votre e-mail">
            <Input
              aria-label="Votre e-mail"
              type="email"
              value={preferences.author.email}
              autoComplete="email"
              className="w-64"
              onChange={(event) =>
                setPreferences({ author: { ...preferences.author, email: event.target.value } })
              }
            />
          </Setting>
        </Section>

        <Section title="Clavier">
          <Setting
            label="Raccourcis à une touche"
            hint="j, k, c, g puis r… Ctrl et ⌘ marchent toujours. À désactiver si une aide technique utilise ces touches."
          >
            <Segmented
              label="Raccourcis à une touche"
              value={preferences.shortcuts}
              onChange={set("shortcuts")}
              options={[
                { value: true, label: "Activés" },
                { value: false, label: "Désactivés" },
              ]}
            />
          </Setting>
        </Section>
      </PageBody>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={title} className="rounded-xl border bg-card">
      <h2 id={title} className="border-b px-4 py-2.5 text-sm font-semibold">
        {title}
      </h2>
      <div className="divide-y">{children}</div>
    </section>
  );
}

/**
 * A setting: its name and what it does, its control beside them when the row has room, under them
 * otherwise, as wide as the row on a phone. The choices of a control never wrap. The hint describes
 * the control (`aria-describedby`): a screen reader on it hears what it is for.
 */
function Setting({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  /** The one control of the setting, which takes `aria-describedby`. */
  children: ReactNode;
}) {
  const hintId = useId();
  const control =
    hint && isValidElement<{ "aria-describedby"?: string }>(children)
      ? cloneElement(children, { "aria-describedby": hintId })
      : children;
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
      <div className="min-w-0 grow basis-48">
        <div className="text-sm font-medium">{label}</div>
        {hint && (
          <p id={hintId} className="text-xs text-muted-foreground">
            {hint}
          </p>
        )}
      </div>
      <div className="max-w-full shrink-0 max-sm:w-full max-sm:[&>[role=group]]:flex max-sm:[&>[role=group]>button]:flex-1">
        {control}
      </div>
    </div>
  );
}
