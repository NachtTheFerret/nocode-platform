import { createFileRoute } from "@tanstack/react-router";

import { Markdown } from "#src/components/markdown";
import { PageBody, PageTitle } from "#src/components/page-frame";
import { PageHeader } from "#src/components/page-header";
import { PageHeading } from "#src/components/page-heading";

export const Route = createFileRoute("/help/versions")({
  component: VersionsHelp,
});

/** How the versions of a workflow work (ADR 0022), for whoever meets one in the console. */
const SOURCE = `Un run durable peut durer des jours : il dort, attend un événement, reprend. Pendant ce temps, le code de son workflow peut changer. La version d'un workflow dit avec quel code ses runs avancent.

# Un run garde sa version

Chaque run démarre sur la version courante de son workflow et la garde jusqu'au bout. Un run de la v3 continue avec le code de la v3, même quand la v4 est en place : ses étapes déjà faites ne sont pas refaites, et celles qui restent sont celles qu'il attendait.

# Quand un changement demande une nouvelle version

Un changement est **compatible** s'il ne gêne pas les runs en cours : ajouter des étapes à la fin, changer un réglage. Il reste dans la même version.

Il est **cassant** s'il retire, déplace ou remplace une étape, ajoute une étape dans un bloc, change ce que fait une étape, la condition d'un « si », ce que parcourt une boucle, ou le déclencheur. Les runs démarrés avant ne retrouveraient plus leurs étapes : il faut une nouvelle version.

Un workflow lancé par une requête HTTP n'a jamais de run en cours : il ne change pas de version.

# Ce que fait l'outil

- **Au commit**, la fenêtre des changements annonce les nouvelles versions et pourquoi. L'ancien code est gardé dans \`<workflow>.v<N>.workflow.ts\`, à côté du workflow, et le nouveau prend le numéro suivant.
- **Pour le code écrit hors de l'outil**, un changement cassant sans nouvelle version est une erreur du panneau Problèmes, avec « Créer la version N ».
- **Sur la page d'un workflow**, « v4 · abc1234 » donne sa version courante et le commit qui l'a créée. L'onglet Versions dit, pour chacune, pourquoi elle existe, son commit, son état et ses runs pas finis.

# Les états d'une version

- **Courante** : les nouveaux runs la prennent.
- **En vidage** : une ancienne version dont le code est encore gardé, pour les runs qui l'utilisent.
- **Retirée** : plus aucun processus en marche n'a son code.

Quand plus aucun run pas fini n'utilise une ancienne version, dans aucun environnement, le panneau Problèmes propose de la **retirer** : la suppression de son fichier part dans les changements, à commiter.

# Un run bloqué

Si le code de sa version n'est plus dans aucune instance en marche, un run est **bloqué · version absente**. Il repart seul dès que ce code revient. Sur sa page, « Restaurer le code de la vN » le retrouve dans l'historique de la branche et le remet en brouillons ; on peut aussi annuler le run.
`;

function VersionsHelp() {
  return (
    <>
      <PageTitle parts={["Comment marchent les versions", "Aide"]} />
      <PageHeader crumbs={[{ label: "Aide" }, { label: "Versions" }]} />
      <PageBody width="narrow" className="gap-4">
        <PageHeading>Comment marchent les versions</PageHeading>
        <Markdown source={SOURCE} level={2} />
      </PageBody>
    </>
  );
}
