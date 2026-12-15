import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { Markdown } from "#src/components/markdown";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";
import { SOURCE_LANGUAGE } from "#src/i18n/languages";

export const Route = createFileRoute("/help/versions")({
  component: VersionsHelp,
});

/** How the versions of a workflow work (ADR 0022), for whoever meets one: a text per language. */
const TEXTS = import.meta.glob<string>("../../locales/*/versions.md", {
  eager: true,
  query: "?raw",
  import: "default",
});
const textIn = (language: string) => TEXTS[`../../locales/${language}/versions.md`];

function VersionsHelp() {
  const { t, i18n } = useTranslation("shell");
  return (
    <>
      <PageTitle parts={[t("help.versions.title"), t("help.title")]} />
      <PageHeader crumbs={[{ label: t("help.title") }, { label: t("help.versions.name") }]} />
      <PageBody width="narrow" className="gap-4">
        <PageHeading>{t("help.versions.title")}</PageHeading>
        <Markdown source={textIn(i18n.language) ?? textIn(SOURCE_LANGUAGE) ?? ""} level={2} />
      </PageBody>
    </>
  );
}
