# Translations

English is the source language. The language is chosen in **Settings** and kept in the browser.

## Where the texts are

| Texts                                | English                                 | Other languages                  |
| ------------------------------------ | --------------------------------------- | -------------------------------- |
| The console                          | `apps/web/src/locales/en/<part>.json`   | `locales/<language>/<part>.json` |
| Problems and refusals about the code | `packages/element-index/src/words.json` | `locales/<language>/code.json`   |
| Checks of what is typed in a form    | `packages/schemas/src/words.json`       | `locales/<language>/forms.json`  |

A component reads a text with `t("part.key")`. A function outside a component uses
`i18n.t("part:key")`, when it needs the text: never in a constant, which would keep the language of
the moment.

A server never sends a sentence to display. It sends a code, or a key with its values, and the
console says it. The English `message` beside it is for the logs.

## Rules

- A key says what the text is for, not what it says: `delete.confirm`, not `areYouSure`.
- A text is a whole sentence, with its values in it. Never join pieces: the order of words changes
  with the language.
- Use `{{count, number}}` with `_one` and `_other` for plurals.
- Put a link or a style in the text with a named tag, through `<Trans>`: `See <to>the run</to>`.
- A word used in several parts goes in `common.json`.
- Change all the languages in the same commit. A test names any key, value or plural that is missing,
  and another opens every page in English and fails on a French word.

## Add a language

1. Copy `apps/web/src/locales/en` to `locales/<code>`, and the two `words.json` above to
   `code.json` and `forms.json` in it.
2. Translate the files.
3. Add a line to `apps/web/src/i18n/languages.ts`.
4. Run `pnpm --filter @repo/web test`: it lists what is missing. A missing text shows in English.

Dates, numbers and lists follow the language by themselves. If nouns change form after an article,
add a format to `apps/web/src/i18n/formats.ts`, as French does.

## Glossary

Use the same word for the same thing, everywhere.

| English                    | French                       | Meaning                                         |
| -------------------------- | ---------------------------- | ----------------------------------------------- |
| run                        | run                          | One execution of a workflow                     |
| step                       | étape                        | A recorded part of a run                        |
| part                       | élément, partie              | What the flowchart and the stack show           |
| draft                      | brouillon                    | A change not committed yet                      |
| payload                    | données                      | The content of an event                         |
| trigger                    | déclencheur                  | What starts a workflow                          |
| attempt                    | essai                        | One try of a step                               |
| retry (a run)              | reprendre                    | Go on from the step that failed                 |
| relaunch (a run)           | relancer                     | Start a new run with the same input             |
| try again                  | réessayer                    | Do the last action of the page again            |
| disable / enable again     | couper / réactiver           | A workflow, whether it takes new runs           |
| cancel / undo              | annuler                      | Stop a run / take back an edit                  |
| discard                    | abandonner                   | Throw a draft away                              |
| current, draining, retired | courante, en vidage, retirée | The states of a version                         |
| Flow                       | Flux                         | The page that maps applications and events      |
| flowchart, stack           | organigramme, pile           | The two visual views of a workflow              |
| execution server           | serveur d'exécution          | `apps/executor`                                 |
| host                       | hébergeur                    | GitHub, GitLab, Gitea, Forgejo                  |
| merge request              | demande de fusion            | At every host, GitHub included                  |
| admin key                  | clé d'administration         | `ADMIN_API_KEY`                                 |
| code of the tool           | code de l'outil              | What the tool wrote in a project and can update |

The console addresses people as "you" in English and “vous” in French. Sentences are short, and say
what to do next.
