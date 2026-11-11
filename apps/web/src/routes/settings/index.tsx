import { createFileRoute } from "@tanstack/react-router";
import { RotateCcw } from "lucide-react";
import type { ReactNode } from "react";

import { PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { Button } from "#src/components/ui/button";
import { Segmented } from "#src/components/ui/segmented";
import {
  type Preferences,
  resetPreferences,
  setPreferences,
  usePreferences,
} from "#src/lib/preferences";
import { describe, useNow } from "#src/lib/time";

export const Route = createFileRoute("/settings/")({
  head: () => ({ meta: [{ title: "Réglages" }] }),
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
      <PageHeader crumbs={[{ label: "Réglages" }]} />
      <div className="mx-auto max-w-3xl space-y-6 p-6">
        <div className="flex flex-wrap items-center gap-3">
          <PageHeading>Réglages</PageHeading>
          <span className="text-sm text-muted-foreground">Gardés dans ce navigateur.</span>
          <Button
            variant="outline"
            size="sm"
            className="ml-auto"
            onClick={() => resetPreferences()}
          >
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
            hint="Une date montre toujours sa valeur exacte, locale et UTC, au survol."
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
      </div>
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

function Setting({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
      <div className="min-w-48 flex-1">
        <div className="text-sm font-medium">{label}</div>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </div>
  );
}
