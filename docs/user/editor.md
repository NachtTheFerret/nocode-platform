# The editor

The editor works on a branch of the project. What you change is saved as drafts, on the server, and
goes into the repository when you commit.

## Find your way

The explorer shows the project by its elements (workflows, functions, events, tables) or by its
files. Right-click a folder to create something in it or to delete it, a file to rename, move or
delete it. Search looks through the whole branch.

A folder is deleted with all its files, 200 at most, in your changes: nothing leaves the branch before
the commit. The window says what it takes out of other files, what still uses the folder, and which
application goes with it. A folder that holds migrations cannot be deleted.

The tool knows an application by the `package.json` of its folder. Delete that file, and the tool no
longer builds nor deploys the application from that branch; the rest of the folder stays.

What makes a file an element is the end of its name:

| File           | Element                              | Views                  |
| -------------- | ------------------------------------ | ---------------------- |
| `.workflow.ts` | Workflow                             | Flowchart, Stack, Code |
| `.function.ts` | Function shared by several workflows | Code                   |
| `.event.ts`    | Event                                | Form, Code             |
| `.table.ts`    | Table of the database                | Form, Code             |

## Visual views

The flowchart and the stack are read from the code, and written back to it. The tool changes only
the lines concerned, and keeps your comments and your formatting.

Some code has no visual form. It shows as a **Code** part, kept as it is, that you change in the
Code view. Nothing is lost by switching views.

When an edit is refused, the tool says why. The most common reasons are a name already taken, a
value used further down, and code that only exists in the Code view.

## Code view

The Code view has completion, errors, **Go to the definition**, **Find the references**, **Rename
the symbol** and **Format the file**. They need the packages of the branch to be installed, which the
tool does by itself. The Problems panel gathers what is wrong in the project.

## Tables

Add a column, choose its type, its default and its constraints. You never write the migration:
after the commit, the tool generates it with drizzle-kit and commits it in turn. If a column may
have been renamed rather than deleted and created, it asks you. It does not ask about a column you
renamed with the tool, in its form or in the Code view: the tool keeps its values.

Renaming a column, or a field of an event, also renames it in the code that reads it, in every
application: each file changed becomes a draft. When something has to be written by hand, the tool
gives the file and the line. TypeScript must be ready, as the status bar says.

The pencil beside the type of a column changes it: pick the new type, with the values of a list or
the table a relation points at. The rest of the column stays as it is; its default stays when the
new type means the same by it (a number, the time of writing), and goes otherwise. The key of a
table is changed in the Code view.

Deleting a table or a column deletes its data as soon as the migration is applied. Changing the type
of a column may change its values for good: a decimal made an integer is rounded, and a text longer
than the new length is cut. The commit window says so before you commit.

## Commit

**Changes** lists your drafts with their differences. Tick what goes into the commit. The window
warns you about:

- a file that others need and that you did not tick;
- TypeScript errors in the open files;
- a [new version of a workflow](workflows.md#versions), and why it is needed;
- what the commit does to the data of Dev: the rows or the values it erases, rounds or cuts, and the
  changes of a table that its rows may refuse. Check the box to confirm what is lost.

If the branch changed under a draft, merge it in the editor first. After the commit, the checks run
in the background, and Dev is deployed again.
