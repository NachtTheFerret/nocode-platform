# 0019. The editor: TypeScript as the only source, the git repository as the reference

Date: 13 November 2026. Status: accepted, completed and partly replaced by ADR 0020 (environments,
executor, file suffixes, functions in place of the blocks). "Docker without the key of the house" is
dropped.

## Context

Phase 3 of the design reaches the workflow editor (stages 6 and 7). Five mock-up proposals were
drawn: A the stack, B the canvas, C the flowchart, D the story, E the text and the stack. The owner
annotated them on 13 November 2026, then they were discussed.

That discussion changes several choices of the design:

- the definition format in JSON;
- the local generation into a folder;
- the notion of module specific to the tool.

The decisions on the engine hold: an in-house engine, Postgres as the source of truth, BullMQ only
for the wake-up, the `wf` tables.

## Decision

### TypeScript is the only source

- **No more definition in JSON.** The code of the project is the definition. The tool reads the
  TypeScript to draw, and rewrites it after a visual change. The Zod schemas of
  `packages/definition` remain the in-memory model of the editor; they are no longer written to
  disk. _Revised on 25 November 2026: the tool only writes small changes of the text, see the
  revision at the end of this ADR._
- **The style.** Imperative, with decorators by default: a class `@Workflow({ … })` that implements
  `WorkflowRun`, as the generator already writes it. In the body:
  `const product = await ctx.step(…)`, real `if`, `try` and `for`.
- **The folders.** The tool's notion of "module" disappears: they are folders. The NestJS modules
  stay in the folders that need them, since dependency injection goes through them.
- **The identity of an element** is the `slug` written in its decorator (the name, for an event or a
  table), not the path of its file. Moving a file makes it lose neither its drafts nor its runs.
- **Discovery is static**, like that of NestJS: a decorated class, registered in the `providers` of
  a module. The tool never executes the project to find its elements, and therefore only sees what
  the application starts.
- **A known subset**: step, If, Try, For each, call of a function or a workflow. The rest shows as
  opaque code blocks, editable in the Code view.
- **Rewriting stays simple.** The whole file is printed again from the model, then formatted with
  the version of the project's formatter. A comment follows the step that comes after it; an opaque
  block is copied as is. There is no targeted writer. _Revised on 25 November 2026: targeted changes
  of the text, see the revision at the end of this ADR._
- **The durability rules** are a lint. In a durable workflow, it forbids `Date.now()`,
  `Math.random()` and the call of an injected service outside a `ctx.step`. It also reports the
  `ctx.step` hidden in a utility, invisible in the flowchart.

### Functions and calls of workflows

- **A function** behaves like a workflow, but without a trigger, a journal or a version: a class, a
  decorator and a `run` method. The name of the decorator remains to be chosen, since `@Function`
  would hide the `Function` of JavaScript.
  - Called from a workflow, it counts as one step: its result is recorded in the journal, and it is
    tried again as a whole.
  - Inside it, waiting, sleeping and emitting are forbidden.
- **A call of a workflow** takes one of two forms:
  - "start without waiting", which amounts to emitting an event;
  - "start and wait": the parent sleeps until the end of the child. This is an addition to the
    engine.

  An HTTP workflow does not wait for a durable workflow, and cycles are refused. Changing the input
  of a workflow that is called breaks those that call it.

### The git repository is the reference

- **The repository of the project is authoritative for the committed code.** The user gives a URL
  and a token, at any host, and the tool does ordinary git. There is neither an in-house git server
  nor a GitHub or GitLab API for now. _Revised on 15 December 2026: the code the tool wrote is
  updated through a merge request (ADR 0030)._
- **No agent on the developer's machine, and no linked folder.** Developers work with git, or in the
  editor. What they have not pushed, the tool does not see, and that is intended.
- **The drafts** live in the database of the tool, per branch and per file, and are saved by
  themselves.
  - A soft lock warns when someone else is changing the same file.
  - The drafts of a branch that has disappeared are listed apart, with "Move to…" and "Discard".
- **No "Publish".** A "Changes" dialog lists the changed files of the branch with their diff. You
  tick what you want, write a message, then commit. The validation runs there.
  - The commit is never automatic; automatic behaviours may come later.
  - The author of the commit is the person signed in to the tool.
- **The branches.**
  - Each environment has a default branch, Local included (for example `dev`).
  - Each person chooses their working branch without breaking that link.
  - The protected branches and environments are read only in the tool. Once GitHub or GitLab is
    linked, their own rules take over.
- **The history and the version numbers displayed** wait for the integration of GitHub or GitLab, so
  as not to duplicate git. The version counter of the engine (`runs.version`) does not change.

### The execution server

- **One isolated Docker container per project.** It keeps the fetched repository and the install
  cache.
- **What it does:**
  - it fetches and pushes the repository, and installs the dependencies;
  - it runs the drizzle-kit of the project, since the migrations depend on its version;
  - at each commit, it runs `tsc`, the lint and `nocode check`: it is our CI;
  - it runs the TypeScript language server of the editor.
- A single job at a time per project. The container stops when it is no longer used.

### The editor

- **Three views of a workflow**: Flowchart (by default), Stack, and Code, the exact TypeScript file.
  The choice is remembered for each person, and the selection is shared between the views.
- **The settings of the step** chosen open in a drawer on the right.
- **The trigger is at the top** of the stack, **the response at the bottom**.
- **The explorer** shows all the files of the project, in a single tree, with an adjustable
  separator.
  - The files of elements carry their icon and open in the views. An "Elements only" filter hides
    the rest.
  - Read only: the generated files, the migrations, the lockfile. Hidden: what `.gitignore` ignores.
  - A folder loads when it is opened, and the search is done in the container. The index of the
    elements covers the whole repository.
- **The code editor**: CodeMirror 6, connected to the TypeScript language server of the container
  (completion, errors, definition, renaming). It is an editor, not a web IDE: no terminal, no
  debugger, no extensions.
- **An input field** carries an icon that opens its constraints and its documentation. Objects and
  named types will come later.
- **The documentation**: the source and the preview side by side, always. Its links can point to the
  workflows and routes of the project.
- **No version warning while editing**, neither for a v2 nor for a renaming: they come at
  deployment.
- **The rule with the console**: a thing is changed in a single place, the editor, which shows the
  source. It is seen in several, and the console shows what is running. The duplicates between the
  editor and the other menus are to be reviewed with the interface.

### Environments and deployment

- **The tool does not deploy**: the developer hosts where they want.
- **The deployed application says what it is.** The admin API gives its commit and the versions of
  its workflows.
- **`nocode check --env <environment>`**, optional, compares the code to deploy with what is running
  before a deployment.
- **As it starts, the engine** finds the unfinished runs whose version is no longer in the code and
  marks them "blocked: version missing", instead of resuming them wrongly.
- **The environment variables** are declared per project, in the env schema. Their values live at
  the hosting provider, per environment. The tool only knows the names; the admin API will be able
  to say which ones are missing, never their value.

### The CLI

`nocode`, a provisional name, comes down to two commands:

- `nocode check`: the validation, the durability, the migrations, the versions;
- `nocode upgrade`: update the engine and the conventions of an existing project.

The scripts `generate` and `blocks` of `packages/generator` become useless once the TypeScript is
read directly.

## Proposed, to be validated: Docker without the key of the house

Talking to the Docker daemon amounts to being an administrator of the machine. Only a separate
service therefore has access to it.

- **The executor** is the only one to talk to Docker. It goes through a proxy that only lets through
  create, start, stop and execute, and only on the containers it has labelled.
- **A closed list of actions.** The API of the platform talks to it on the internal network, with a
  shared secret, and can only ask for: fetch, commit and push, install, generate a migration, check,
  start or stop the language server. Never a free command, nor an image or a volume chosen by the
  caller.
- **The containers** start from our image (Node, pnpm, git) and run with a non-root user, without
  privileges. They have:
  - limits of processor, memory and processes, and a time limit per job;
  - no Docker socket inside;
  - a network output limited to the git host and the npm registry.
- **The git token** is encrypted in the database. It is only passed to the job that needs it, and is
  never written in the volume.
- **Later**, the executor may move to another machine, or to a stronger isolation (gVisor,
  Firecracker), without changing its API.

## Consequences

- **Replaced in the design:**
  - the definition format in JSON (section 3), including `{ "ref" }` and `{ "expr" }`, which become
    TypeScript;
  - the local generation by the CLI;
  - the drafts in JSON;
  - the tool's notion of module, which PRs #40 and #41 added and which is to be reworked;
  - stages 5 to 10 of phase 3.
- **Kept:** the engine, the runs, the admin API, the console, and the in-memory model with its rules
  (the scope of values, the validation, the comparison of versions), now fed by the TypeScript.
- **To build:** the reader from TypeScript to the model, the reprinting, the durability lint, the
  execution server, the git synchronisation, the explorer, the code editor. _Revised on 25 November
  2026: in place of the reprinting, a writer of targeted changes of the text._
- **To lighten:** today's code was designed to be generated, and will now be written by people.
  Section 3 of the design lists what changes:
  - the `module` field disappears;
  - `emits` and `waits` are read in the code;
  - the repeated input of each step disappears;
  - the database goes through helpers of the engine.
- **The tests:** before any visual change, a round trip over the whole example project Boutique:
  read, print again, find the same file. The bulk of the tests is done before the owner tests for
  themselves. _Revised on 25 November 2026: the round trip makes targeted changes on the
  demonstration and the examples of the generator, see the revision at the end of this ADR._
- **The new dependencies**, each to be validated by the owner: the CodeMirror packages for
  autocompletion and TypeScript, an LSP client, a TypeScript parser, the Docker proxy.

## Order of construction

1. The execution server, the git synchronisation, the explorer and the code editor: the project can
   already be changed from the tool.
2. The index of the elements, then the flowchart and the stack, for reading.
3. Visual editing, with the reprinting and its round-trip tests. _Revised on 25 November 2026:
   targeted changes of the text, see the revision at the end of this ADR._
4. The functions and the calls of workflows, which change the engine.
5. Later: GitHub and GitLab through their API, the history, the env values in the tool.

A new mock-up, made from this ADR, comes before the development.

## Open points

- **The vocabulary:** "Undo" for `rollback`, "To undo" for `undo`; "On failure" and "Always" for the
  parts of Try, "Otherwise" only for If.
- **The example project:** `ship-order` starts on `order.created` in its files, but on `order.paid`
  in the console.
- **The phone:** which changes are allowed there.
- **The name of the decorator of the functions.**
- **The status "blocked".** `runs.status` is a `text` without a constraint, so there is no
  migration, as for `paused`. Adding this status remains to be accepted by the owner.
- **The duplicates** between the editor and the other menus of the console.

## Revision of 25 November 2026: targeted changes of the text

Since ADR 0023, a workflow is ordinary code: imports, a class, `@Step` methods with a free body,
helper methods, comments everywhere. The model only knows the outline of `run`. Printing the whole
file again from it would mean modelling all of TypeScript, or copying as is everything it does not
know, which amounts to changing the text where it needs to be. The owner accepted to say it that
way.

- **A visual change is a small change of the text**, where the index says the part is
  (`editWorkflow` of `@repo/element-index`). The writer reads the file once, with the reader, and
  writes at the indentation of the place. The rest of the file stays as it is written.
  - A setting changes an option of the `@Step` decorator (or the third argument of `step()`): the
    attempts, the delay between two attempts, the value with which the run goes on. Or the duration
    of a `sleep`, the time limit of a `waitFor`, the scope of a `rollback`. For a failure, only what
    is given is written: changing the code keeps a message written in code.
  - Deleting removes the statement with its comments (above it, and at the end of the line), the
    methods of the steps that nothing calls any more with what undoes them, and the imported names
    that nothing reads any more. A `return` whose value is a part keeps it, as an `await`.
  - Adding writes the statement after a part, at the head of a block or at the end of `run`. A
    missing branch (`catch`, `finally`, `else`) is created. The method of a new step goes after the
    last `@Step` method, or else after `run`; the imports it needs go in their place among the
    others.
  - Renaming changes the method of a step, its calls and the `undo: "…"` of the `@Step`s that name
    it. Or the key of a step written in place, of a group, of a `sleep` or of a `waitFor`: the
    variable that receives the event keeps its name.
- **The step that undoes another** has, in the outline, the place of the step it undoes: a change
  designates it with `undo: true`. Its settings go in its own `@Step`, and renaming it renames its
  method and the `undo: "…"` that names it. The editor does not remove it and adds nothing after it:
  the Code view does.
- **The settings and the documentation of the workflow** (batch E, mock-up V2-workflow-reglages, 29
  November 2026). A workflow has three tabs: Steps (the flowchart, the stack or the code), Settings
  and Documentation. The last two write in the object that `@Workflow({ … })` or
  `defineWorkflow({ … })` receives, through small changes of the text, like the drawer.
  - **Settings** changes the name, "Undo what was done if the run fails" (`rollbackOnFailure`) and
    the event that starts the workflow, chosen among those of the application. The input, which must
    be the schema of the old event, becomes that of the new one, like the types the file builds on
    it, and the import follows; the writer refuses as soon as the file depends on the old one in
    another way (another workflow that reads it, a `run` that types its input by hand…), because the
    code would read the wrong event without tsc always saying so: the list is in the README of
    `@repo/element-index`. The tab shows the fields of the input, which are changed in the file of
    the event, and, after a change, those of the old one that the new one does not have.
  - **The fields of the input** (G3 of the big test, 7 December 2026): a table Field, Type, Array,
    Optional, Constraints, one chip per constraint, those on the whole below. They are read in the
    zod of the schema, that of the event or that of the workflow, without executing it: what the
    reader does not read keeps its code, a type `code` or a rule named by its method. The fields of
    an object follow it flat, each with its path (`items[]`), so that the contract of the index,
    which gives the schema of an event, has no recursion. The button after the chips opens the
    popover "Constraints · field" (8 December 2026): the bounds, the integer and the multiple of a
    number, the length, the format and the pattern of a text, the number of items of an array, the
    values of a list of values, each written when its field is left, like a setting, by the zod
    writer of `@repo/element-index`. It only changes the method of a constraint that changes; what
    it does not write stays to the Code view, and it says so. To these are added (8 December 2026)
    "After" and "Before" of a date, `.min(new Date("…"))` and `.max(…)` of zod, inclusive, a day or
    a moment with its time zone; and "No duplicates" on an array. Zod has no method for it: the tool
    writes a single form,
    `.refine((items) => new Set(items).size === items.length, "Expected no duplicates")`, which the
    reader recognises, and only on texts, numbers, values or booleans: `new Set` takes two dates or
    two objects as different even when they say the same thing. "After" and "Before" relative to
    another field, which the mock-up mentions, would take a `.refine` on the whole object: they stay
    to the Code view. The rules in code are changed there too (8 December 2026, "Constraints in
    code"): a rule that only checks, `.refine` or `.superRefine`, shows its check in code and the
    message of a `.refine`, each written in its place, and "Remove" takes it away; "Constraint in
    code" adds a `.refine` to the field, and "Constraint on the whole", under the table, to the
    schema. A rule is recognised by its place and its code as they were read: changed since, it is
    refused. A rule that changes the value (`.trim()`, `.transform(…)`) is read in code and stays to
    the Code view, like a message given in code. Each field is changed in its row (8 December 2026):
    its name in a field, written when it is left; its type in a list (text, number, boolean, date,
    list of values, which first asks for its first value, object); Array and Optional as boxes;
    "Remove". "Add a field" writes a text named `field`, whose name, selected in its field, is typed
    over, as a new part takes the name of its kind (P7). The writer of the fields of
    `@repo/element-index` only changes what changes: another type leaves the constraints of the old
    one and keeps the array, `.optional()` and the documentation. It refuses what it would leave
    wrong (another type on rules in code or on a default, "optional" removed when a default leaves
    it optional), and the row says why. Renaming a field only changes its key: the code that reads
    it is shown wrong by tsc. The "+" beside the type of an object adds a field to it (8 December
    2026), named like a new field, which follows the object under its path; an object the reader
    does not read field by field (a spread, `z.record`) stays to the Code view. An object that has
    fields keeps its type: changing it would lose its fields, which only the code can decide to keep
    elsewhere. The last button of the row opens "Documentation · field" (8 December 2026): the text
    of its `.describe("…")`, which zod gives to the JSON Schema of the schema, hence to whoever
    sends it. It is written on Enter or when it is left, emptied it is removed; a documentation
    given in code (a constant, `.meta(…)`) stays to the Code view. The index relays it: the input
    drawn from an event shows it read only.
  - **Read only**: the slug, by which the runs in progress and the journal know the workflow; the
    route of an HTTP workflow, because in a generated app `route` only tells it to the admin API,
    and it is the controller of its module that serves it. Changed in the settings alone, the old
    route would still start the workflow, and the new one would answer 404: it is changed in the
    Code view, with its controller.
  - **Documentation**: the `description` in Markdown, typed beside its preview (above it when the
    pane is narrow). It is written when typing stops (800 ms), when the field is left and when the
    pane goes away; closing the browser tab during the pause asks first. Its links name an element
    of the project (`workflow:create-order`, `route:POST:/orders`, `event:order.paid`), which the
    "Link" menu searches and which the preview draws like the element. The type of `defineWorkflow`
    has no `description`, which tsc would refuse: such a workflow is documented as a `@Workflow`
    class.
  - **Left to the Code view**, and the console says so: a setting written in code (a constant, a
    shorthand, what a `...` may give), except a name written in code after its colon, which a typed
    value replaces; the event when the input is not its schema, or when `run` types it by hand; the
    input of an HTTP workflow; another kind of start (scheduled, a table…).
- **The values** (batch D, mock-up V3-valeur, 28 November 2026): the condition of an If, what an
  Emit sends, what a wait waits for, the method, the address, the headers and the body of an HTTP
  step. Each value is a reference to a name the code has where it goes, a fixed value or an
  expression, chosen in the drawer. These names are those the code declares and can read there: the
  input, the result of an earlier step, the item or the counter of a loop, a variable declared
  before, a function of the block, then what the file imports and declares at its level; a step as a
  method has its parameters and what its body declares before, not what `run` declares. `undefined`,
  `NaN`, `Infinity` and `globalThis` are read as an expression, like a string with an escape that
  JSON does not read (`"\x41"`, `"\0"`; `'it\'s'` stays a fixed value), a BigInt or a number too
  large (`1e400`). The reader classifies each written value, and gives the names known at a place;
  the writer refuses a reference to a name the code does not have there (a name that a block
  declares further on hides the one outside), an expression that is not one, and a header with a
  name `fetch` would refuse, which is not an HTTP token (`Content Type`). An address or a method
  written as a shorthand (`{ url }`) becomes a property (`url: …`). Left to the Code view: an object
  that is not written field by field (with a `...`, a method, a computed key, or a shorthand like
  `{ headers }` and `{ match }`), a body given by a value (`body: order`), options that are not an
  object (`httpRequest(options)`), a method written in code (`method: verb`); and a condition or a
  value that calls a step or the engine, because rewriting it would take that call out of the
  workflow: the writer refuses it, and the drawer shows such a condition whole, read only.
- **The completion of an expression**: in the Expression mode of a value (the condition of an If, a
  field of the payload, of the matching, of the headers or of the body, the address; the method
  stays a choice), the drawer suggests as you type what the TypeScript of the branch suggests at
  that place. It goes through the client of the language server the editor has already opened: no
  extra connection, and none of the three places of a project. The question bears on a copy of the
  file beside it (`<name>.__expr__.ts`, in the same folder, so that its imports and its scope are
  its own). This copy holds the text the outline read, with the typed value where the writer would
  write it. The file itself receives nothing of what is typed and stays to the Code view.
  - TypeScript 7 suggests neither the literals of a union nor the keys of an object in an open
    string. A string open before the cursor, which the value does not close further on, is therefore
    closed at the cursor in the copy, with its bracket after a `[` (`input[""]`). With the cursor in
    a string the value already closes, the copy is the value as is, and a suggestion replaces the
    whole literal. Saying whether a quote further on closes the string of the cursor or opens
    another is a heuristic, described in the code: being wrong in one direction would let a
    suggestion erase the code up to that quote, so the rule leans the other way, where TypeScript
    suggests nothing (a literal further on that starts with punctuation, `"/refunds"`).
  - The copy opens at the first question of a drawer and closes with it: another part, the Code view
    or another file close it. It never receives a `didChange` before it opens or after it closes,
    nor a `completionItem/resolve`: each of them stops TypeScript 7. A question that the typing has
    overtaken is cancelled (`$/cancelRequest`).
  - The drawer does not suggest what it must not write: what starts from `this` or `super` (a call
    of a step; nothing is asked after `this.`), a variable or a class declared further on, an import
    to add, a snippet. Reading there a name declared further on would fail at run time, and the
    writer only checks the syntax of an expression, not the names it reads: the list alone keeps it
    out. A name the expression itself binds before the word is suggested: the parameter of one of
    its functions (arrow, `function` or method), what a `const`, a `let`, a `var`, a `for…of` or a
    `catch` declares, destructuring included, the name of a function or a class. The scope of each
    of its functions is not read: the parameter of a neighbouring function counts too, and a name
    declared further on goes through when it bears it (accepted: `f((label) => label) && la`
    suggests `label`). The names of the engine imported by the file (`emit`, `sleep`…) are still
    suggested, as in the list of references.
  - A suggestion taken replaces the word without writing anything. Enter then writes, as for any
    value. Escape first closes the list, then restores the value, then closes the drawer. Tab never
    takes a suggestion.
  - If TypeScript is not ready, no list opens, and Ctrl Space says why. The state of the server and
    "Reconnect" stay in the bar of the Code view.
- **The fields of a result**: in Reference mode, the list suggests under each name its fields
  (`label.status`, `delivered?.order_id`). The result of a step rarely has a written type
  (`return httpRequest(…)`) and the index does not read types: it is TypeScript that gives them,
  through the same copy, as if it saw a dot typed after the name in place of the value. The
  questions go out when the field takes the focus, one per name, one after the other; they are
  abandoned when the focus leaves it, and do not come back for a name already known as long as the
  code is not read again. Only the fields and properties are kept, not the methods, and only those a
  reference can name. The names of the file (an import, a table, an event) are not asked for: their
  members are not data of the run. The fields of the input that the index knows are still suggested
  without TypeScript. A field of a field (`label.body.id`) is typed.
- **The inputs of a step**: the drawer of a step written as a method shows, under "Inputs", what its
  call gives it (`this.label(input.order_id, missing)`), argument by argument, each under the
  parameter it fills, with its type, and each a value written in its place in the call. Its names
  are those of the place of the call, not those of the method. A parameter the call leaves out is
  given after the last argument; a parameter further on waits for those before. An injected function
  (`this.invoices.send(…)`) has its parameters in its file, which the reader of a file does not see:
  the index reads them, and the drawer names its inputs like those of a method of the class, those
  the call leaves out included. The writer, which only reads the file of the workflow, takes them by
  their place: those the call gives, and the next one. A function the index does not know has its
  inputs by their place, and only those the call gives can be changed. Spread arguments, or a method
  that takes a rest parameter, stay to the Code view; the step that undoes another has no inputs,
  the engine calls it with what it gives it. There is no call of a workflow: a workflow starts from
  an event (ADR 0023).
- **The database steps** (decided on 6 December 2026: recognised Drizzle, not helpers of the
  engine): a step whose body is a single Drizzle query on the field of its class typed `Db`, as the
  generator writes it, is read as "Read a row" (`select().from(t).where(…).limit(1)`, its row taken
  by `const [x] =`), "Insert a row" (`insert(t).values({ … })`) or "Update"
  (`update(t).set({ … }).where(…)`). Some `emit(…)` and a simple `return` may follow it. Its drawer
  shows its table, named as the index knows it; under "Where", its conditions, each a column of its
  table, a comparison (=, ≠, >, ≥, <, ≤: `eq` to `lte`; "contains", "is in", "is empty", "is not
  empty") and a value, joined by "and" (`and`) or by "or" (`or`); under "Values", the columns it
  writes; and what it does when no row comes back: go on, or fail with a code and a message
  (`if (!x)` or `if (rows.length === 0)`, then `throw new WorkflowError(…)`). To fail, an update
  names its rows (`const rows = … .returning()`). The writer imports from `drizzle-orm` the
  operators it writes, and removes those nothing reads any more. An update keeps at least one
  condition, without which it would change its whole table, and one column; an insert without a
  column takes the default values (`values({})`). The check that an insert returned its row is not
  shown: it always returns it. The rest (`like`, a column of another table, one more statement) is
  read as a code step; conditions or values written otherwise than one by one stay to the Code view.
  The mock-up separated "Where" from "Only if": a Drizzle query does not distinguish them, and all
  its conditions are under "Where", which Postgres checks in the query.
- **The groups of conditions** (batch 2 of the database steps): the mock-up puts an "and" or an "or"
  link between two conditions, but a mix of the two does not say there which goes first. Drizzle
  joins conditions in an `and(…)` or an `or(…)`: all those of a same level are therefore joined in
  the same way, and changing a link changes those of its level. To mix the two, "Add a group" puts
  conditions in brackets, an `and(…)` or an `or(…)` among the others. A group starts with its first
  condition and joins the next ones in the other way than the level around it (`or` among `and`s),
  which is what one wants when adding a group; a condition alone in a group keeps its own (`or(c)`),
  so that the next one still joins that way. A group only goes among other conditions, and leaves
  with its last one. There is only one level of groups: conditions with a group in a group stay to
  the Code view.
- **The comparisons in words** (batch 3 of the database steps): "contains" is `ilike`, whatever the
  case, with the pattern `%…%`. A text is written in it with its `%`, `_` and `\` escaped, so that
  it is searched as is; a name or an expression goes between the `%` of a template
  (`` `%${input.name}%` ``), without being escaped: a `%` or a `_` it holds keeps its meaning of
  wildcard, which could only be corrected by writing an unreadable escape in the code. Another
  pattern (that starts with, a wildcard inside) and `like` stay code. "Is in" is `inArray` of a list
  (`["paid", "shipped"]`) or of a name that holds one; a fixed value is not one, and the writer
  refuses it. Moving to "is in" puts the value in a list, and leaving it takes the value out of a
  list of a single item. "Is empty" is `isNull`, and "is not empty" `isNotNull`, which the generator
  writes for `ne: null`; they have no value. A condition without a value that takes another
  comparison waits for its value to be written.
- **Changing the table** (F-tiroirs-donnees): the drawer of a database step offers the tables of the
  project the index knows, each imported from where it is declared (`@repo/<folder>` for a package,
  `#src/…` for an application). The new one replaces the old one everywhere the query reads it, its
  columns in the conditions included, and its import takes the place of the old one when nothing
  reads that one any more. The columns remain those of the step: a table that lacks a column the
  step reads or writes is refused, with the one that is missing, rather than silently removing
  conditions or values.
- **"Form | Code"** (F-tiroirs-donnees): at the head of the drawer of a database step, Code shows,
  in place of the form of its query, the code of its method: its statements between its braces,
  without their indentation, written like those of a code block (the same refusals). The method, its
  decorator and its parameters stay: what calls it gives them, and its settings have their fields.
  Code that is no longer a query the drawer reads leaves the step in code. A step written as a
  method that no form describes (neither a query nor an HTTP call) therefore shows its code in the
  same way, without the choice: otherwise the field would disappear under the typing. The choice
  remains that of the open drawer: it goes back to Form for another step.
- **Adding a database step** (F-tiroirs-donnees): the add menu opens on "Data": Read a row, Insert a
  row and Update, from a table of the project chosen in the preview. The writer writes them like the
  generator, so that the drawer reads them at once: a read takes the first row
  (`select().from(t).limit(1)`, then `return row ?? null`) and its result is kept under the name of
  the step; an insert takes the default values (`values({})`); an update is written without a column
  or a condition (`set({})`). Drizzle refuses an empty `set`: it changes no row before it is given a
  column, and its drawer says that it needs a condition, without which it would change its whole
  table. A class without a database receives it in its constructor
  (`@Inject(WORKFLOW_DB) private readonly db: Db`), whether it is its own or added; a `db` field of
  another type leaves it to the Code view. The imports of a same module are added in one line, and
  the new lines in the order of their modules.
- **The fields kept** (F-tiroirs-donnees): the drawer of a read ticks the columns of its table it
  keeps, all by default (`select()`), and shows below the shape of a row with the type of each
  column. Unticking one writes the others, each under its name (`select({ id: ordersTable.id })`),
  in the order of the table; "All" goes back to `select()`. A read keeps at least one field: "None"
  unticks everything without writing anything, until one is ticked. Columns written otherwise (under
  another name, computed, spread) stay to the Code view. A write that returns its rows
  (`returning()`) likewise has its "Returned fields": all by default, each under its name
  (`returning({ id: ordersTable.id })`) once unticked; a write that returns nothing has none.
- **Starting a workflow from the add menu** (V3-ajouter-etape): "Calls" offers "Start a workflow",
  and "Workflows of the project" each workflow of the application that starts on one of its events,
  in one click. "Start without waiting" amounts to emitting an event: the element writes the
  emission of the one the workflow starts on, and its drawer is that of an emission, whose payload
  is the input of the workflow. The other workflows that start on this event go too, which the
  preview says. "Start and wait" waits for its addition to the engine. Cycles are refused: a
  workflow is not offered when its event would start that of the open file, directly or through what
  those it starts emit, at any depth (what the code emits, as the index reads it). A workflow that
  starts on an event of a package, or written in a package, waits for the menu to offer those
  events.
- **The steps of the functions in the index** (V3-ajouter-etape): the index reads the `@Step`
  methods of a function, in the order of its class, with their parameters as written and their type,
  and the API relays them. It also says, for a workflow and a function, the modules whose providers
  list them, by the path of their file: a workflow injects without a Nest error what one of its
  modules also provides. The `imports` and the `exports` of the modules are not read.
- **Calling a function from the add menu** (V3-ajouter-etape): "Calls" offers "Call a function", and
  "Functions of the project" each step (`invoices.send`) of the functions of the application that a
  module of the workflow also provides, in one click. A function that only another module provides
  is not offered: the index would have to read the `exports` and the `imports` of the modules,
  without which Nest could refuse the injection at start. The call is written without an input,
  `await this.invoices.send();`, and its drawer opens on its inputs, which the index names: a call
  that does not yet give a mandatory input is a TypeScript error until then, like an emission
  without its payload. The class calls the function through the field where it already holds it;
  otherwise, its constructor receives it under the slug of the function in camelCase
  (`carrier-labels` in `carrierLabels`), numbered if the class already has that name, and the file
  imports it as a value, which Nest reads at run time.
- **The expressions in the diagrams** (P10 A of the feedback on the big test, 7 December 2026): the
  stack and the flowchart read an expression like its code, except its operators, which become signs
  or words. `===` and `==` are "=", `!==` and `!=` "≠", `>`, `>=`, `<`, `<=` ">", "≥", "<", "≤" (the
  signs of the conditions of a database step); `&&` is "and", `||` "or", `!x` "not x"; `x === null`
  (or `undefined`, an empty string, `x.length === 0`) is "x is empty", and its opposite "x is not
  empty"; `x === true` is "x is true", `x === false` "x is false"; `list.includes(x)` is "list
  contains x", and its negation "list does not contain x". A `null` written on the left is read on
  the right (`null === x` is "x is empty"), a mixed `&&` and `||` take brackets, and a value alone
  is read as is ("If `payment.declined`"). The names and the values stay code, each a chip in the
  colours of the editor; a computation or a call (`TRIES - 1`, `isLate(order)`) stays a single chip,
  and a step called in the condition is read by its key. What the list does not name (`typeof`,
  `instanceof`, `??`, a ternary condition) stays a whole chip. Read this way are the condition of an
  If, what a For each goes over, what a Return or an Exit the group returns, and the value with
  which a step goes on when it fails. The drawer shows the code as it is written, to change it.
- **The value of the constants** (P12 A, 7 December 2026): the chip of the name of a simple constant
  carries its value in grey ("`RISK_REVIEW = 70`"). A simple constant is a `const` at the top of a
  file, a single name, whose value is a number (signed or not), a text or a boolean, `as const` or
  not; a list, an object, a computation or a template that inserts a value is not one, and its name
  stays alone. It is declared in the file of the workflow, or imported from a file of the project
  (`#src/…`, `./…`, `@repo/<package>/…`), read on the branch as committed; a name declared in the
  file wins over an imported name. The tooltip says its comment (the one just above the declaration)
  and its line; a click on the chip goes to the declaration. Changing the value from the drawer will
  come later.
- **The code of a code block** (batch 8 of the big test, 7 December 2026): the drawer of a "Code"
  block shows its code in the colours of the editor, without the indentation of its block, in a
  field that grows up to eight lines. What is typed in it is written in its place: its lines take
  the indentation of the block, without the empty lines around it or the indentation they all share;
  a line that starts in a template keeps its spaces, which are text. The writer refuses an emptied
  block (it is deleted), code that cannot be read, and code that would leave its block: read as the
  body of a function, it must remain so to the end (`}` then `function more() {` can be read, but
  would close `run`). Enter starts a line, Ctrl Enter writes, as does leaving the field. The field
  does not offer completion yet: the Code view gives it.
- **The specialised fields** (P15 of the big test, 7 December 2026): a duration (Sleep, time limit
  of a wait, delay between the attempts) is a number and its unit side by side, the units said in
  the language of the interface (written `ms`, `s`, `m`, `h`, `d`). The unit chosen is written at
  once; a decimal number is written with a point; a duration typed whole in the number ("2h") is
  written as is, and what the engine would not read, the writer refuses. A duration of the code that
  the engine would not read shows as is, in a text field. The attempts have − and +, which are
  written at once; − stops at one attempt, and neither moves attempts written in code. The method of
  an HTTP call takes its colour, that of the routes. Then (8 December 2026), the rest of P15 in the
  values: a field of what an Emit sends or of what a wait matches has, as a fixed value, the control
  that the schema of the event (read by the index) gives to its type. A boolean has Yes | No,
  neither as long as it is not given. A list of values has the list of its values. A text
  `z.iso.date()` has a date field. A text `z.iso.datetime()` has a date and time field ("UTC date"):
  the moment typed is written in UTC with its seconds, as `z.iso.datetime()` takes it by default. A
  field added under that name opens on that control. What the control would not show (a value
  outside the list, a day written otherwise, an offset) stays a text, and an array of that type
  keeps the usual types. Then, the same day, a `z.date()` and the values of a database step. A
  `z.date()` is a `Date`: its date and time field writes the expression `new Date("…Z")` and reads
  it again, any other remaining an expression. The index reads, for each column of a table, what
  Drizzle gives of it: the values it lists (`text({ enum })`, a `pgEnum`), its mode and a list
  (`.array()`). The value of a column, in an insert, an update or a condition = ≠ > ≥ < ≤, therefore
  has the control of its type: the list, Yes | No, a `Date` for a `timestamp` (a text in UTC in its
  `"string"` mode), a day for a `date`. A column of numbers, like a field of numbers, opens as a
  fixed value on Number. What Drizzle gives otherwise (a `numeric` as text, a `bigint` as `BigInt`,
  a `date` in `"date"` mode, a list) keeps the usual types. Then the arguments of a call: the index
  already gives the type that each parameter writes, that of a method of the class or of an injected
  function. An input has the control of `boolean`, of `number`, of a `Date` and of a union of texts
  (`"low" | "high"`), a list. The rest (`string`, a type name, a union with `null`) keeps the usual
  types: the index does not resolve types, and the drawer does not guess. The clock in words has no
  place: the engine has no cron trigger, which the design puts off.
- **The actions of a step** (P11 C of the big test, 7 December 2026): a step written as a method
  that does more than one thing shows, under its line of the stack, one sub-line per action in the
  order of its code: each query of the known part of Drizzle (Read, Insert, Update), its guard apart
  ("If missing"), an HTTP call, an emission, what it returns; the consecutive statements the tool
  does not know make one "Code" action, whose lines show in colour on hover. The step keeps its key
  and its type; one of which an HTTP call is only a share is a "Code step" (or a Transaction), which
  says how many actions it does. Beyond three, it is folded from the start, with a summary line
  instead. A click on a sub-line opens the drawer of the step on that action, in its section "Its
  actions", which leads to the lines of each. The actions have no status in a run: the engine
  replays the whole step. In the flowchart, they are sub-boxes in the card of the step, under its
  title; folded, a dotted line sums them up, and the chevron to the right of the title unfolds them.
- **The form of an event** (batch 8 of the big test, mock-up V3-evenement-table, 7 December 2026):
  an event file opens on its form, and its code is one toggle away; the choice is remembered for
  each person, like the view of a workflow. The form shows the description, the payload in the table
  of G3, read again in the browser from the open file, and the workflows of the branch that emit it,
  that it starts or that wait for it, according to the index: by application (the folder
  `apps/<slug>` takes the name of the application with that slug), then by package. Opened at a line
  (a search, a problem), the event shows its code, because the form has no lines. The fields of its
  payload are added, renamed, given another type and removed in their table, and their constraints
  are changed in their popover (G3); its name, in the Code view.
- **Creating a workflow** (batch 8 of the big test, mock-up V3-nouvel-element, 7 December 2026):
  "New workflow", in the explorer, writes the file `<slug>.workflow.ts` in the chosen folder (the
  last folder or file chosen in the tree, or else that of the open file), its class in the providers
  of the nearest module going up to `apps/<application>/src` (in a folder, the module that bears its
  name, or else the first; never that of the engine, `src/workflows/workflows.module.ts`, whose
  controller would make a circular import: from its folder, it is `app.module.ts`, whose object
  providers stay), and, for a request, its route in the controller of that module: the one that
  bears the name of the module, or else the first listed, and if there is none, a controller created
  and added to the `controllers`. The workflow is born without an input or a part; a path parameter
  is then added in the Code view. On an event, it takes the payload of the event as its input, and
  only those of its application are offered. The files go into drafts together, all or none
  (`PUT …/repository/drafts/batch`, three at most): a created file that the branch already has, or
  that a draft already has, refuses the whole (`file_exists`), rather than writing over it. The
  module and the controller are read again after what their pane was saving. The explorer shows in
  their folder the files that a draft adds.
- **The secondary files** (batch 6 of the big test, P14 A, 7 December 2026): the configuration at
  the root (`turbo.json`, `pnpm-workspace.yaml`, `tsconfig*.json`, `.oxfmtrc.json`,
  `oxlint.config.ts`, `lefthook.yml`, `.gitignore`, `.npmrc`), the folders `tooling/`, `docker/` and
  `scripts/`, the lockfile, the migrations and the `.d.ts` files are greyed in the explorer, and a
  screen reader hears it ("Secondary file"). It is a taste in reading, not a rule of the team: a
  preference of each person, kept in the browser (Settings › Editor), Normal, Greyed (by default) or
  Hidden. Hidden, the open file, those that have a draft and their folders stay, greyed: what one is
  working on does not leave the tree. The same file in an application (`apps/api/tsconfig.json`) is
  its own, and is not secondary.
- **The folders** (batch 6 of the big test, 7 December 2026): `apps` is open from the start, read
  with the root: the applications are what one comes to see in the editor. A folder says what it
  holds by its icon: at the root, `apps`, `packages`, `tooling`, `docker`, `scripts` and `docs`;
  under `apps`, an application of the project by its type (an API, a site), from the applications
  the tool knows, until it reads them in `apps/*` (batch 3); a `db` package. The others remain a
  folder, open or closed.
- **The branch menu** (batch 6 of the big test, mock-up F-branches, 7 December 2026): the branch
  button opens a menu that searches as you type. It shows the working branch, then the branches of
  the repository arranged in folders by their first "/", then at the root the others and those of
  the environments, in their order, with the name of the environments that run them and their
  protection. "Create a branch from…" asks for its name, the branch it starts from (the default
  branch of the repository first) and whether the editor moves to it (`POST …/repository/branches`,
  which existed). How far a branch is ahead of the one it starts from ("2 commits ahead" in the
  mock-up) is not said: the tool does not read it yet.
- **The width of the explorer** (batch 6 of the big test, mock-up F-deplacer, 7 December 2026)
  follows its right edge, as the edge of a drawer follows its own: dragged, with the arrow keys,
  kept in the browser, restored by a double-click. Moving a file came next ("Renaming and moving a
  file", below).
- **The menu of the explorer** (batch 6 of the big test, mock-up F-deplacer, 7 December 2026): a
  right click on a row, or the menu key, offers "New workflow…" and "New file" in the folder of the
  row (that of a file; the root below the rows), then "Copy the path", and "Delete…" on a file. The
  new file is named in a field at the head of its folder; a name that is taken, or that the
  repository refuses, is reported as you type. Enter creates it empty, as a draft that starts from
  the head that was read (`PUT …/drafts/batch`, `baseSha` null: the API refuses it if the branch or
  a draft already has it), then opens it. The other entries of the mock-up came next: "New
  function…" and "New event…" with their dialogs, "New folder" and "Make it a module…" below.
  "Delete…" asks once, then deletes the file through a draft without text, which starts from the
  head of the branch and the blob it holds (`PUT …/drafts`); a file that only a draft adds has that
  draft discarded. "Keep the file", when opening it, brings it back until the commit. If open, the
  file closes first, and the editor waits for its panel to be gone: what was typed in it and was
  waiting then goes before the deletion in the queue of the draft, instead of writing the file again
  after it.
- **Renaming and moving a file** (batch 6 of the big test, mock-up F-deplacer, 7 December 2026):
  "Rename" (F2) changes the name in the row itself, "Move to…" asks for the folder, and a file
  dragged onto a folder, or below the rows, goes there. The move is two drafts that the API makes at
  once, in a transaction (`POST …/drafts/move`): the text of the file, or that of its draft, at the
  new path, and a draft that deletes it from the head at the old one; a file that only a draft adds
  leaves nothing there. A path that the branch or a draft already has is refused (409). Undoing it
  is the same move in the other direction: the draft that deleted the file becomes a change again,
  or disappears if the text is that of the branch; the notice under the tree offers it ("Undo"). If
  open, the file closes first, as for a deletion; what was waiting in it goes before the move in the
  queue of its draft, then it opens again at its new path. "Changes" shows a deletion and an
  addition: the letter R of the mock-up would need the drafts to know where they come from. A folder
  does not move. A binary file, at first refused (422), moves since the drafts of bytes (below).
- **The imports of a moved file** (8 December 2026) are rewritten with it, without TypeScript:
  `getEditsForFileRename` would ask the language server for a program loaded with the drafts of the
  whole branch, when the editor only gives it the open file. `element-index` reads the imports with
  Lezer (`import … from`, `export … from`, `import(…)`), resolves them by the conventions of the
  project (relative, `#src/…`, `@repo/<package>/…`) and writes them as they were: a relative one
  stays relative, a `#src/…` stays so as long as the file stays in the same application, and becomes
  `@repo/<package>/…` when it enters a package. The moved file also names its own imports from its
  new folder. The editor finds those that may import it through the search of the branch (its name
  in quotes, as a regular expression), reads each one as it shows it once its saves have arrived,
  formats those in `.ts`, and sends their texts with the move: the API saves all or nothing, and a
  file that has come back to the text of the head loses its draft, so that "Undo" also undoes the
  rewrites. Left as they are: a `require`, a module named by a variable and an alias the conventions
  do not know (the `paths` of a tsconfig). An incomplete search, or one without an answer, does not
  prevent the move: the notice says that some imports may still name the old path. 200 files
  rewritten at most, so that their texts fit in the body of a request.
- **A new folder** (batch 6 of the big test, mock-up F-deplacer, 7 December 2026) is named in the
  field of a new file. Git does not keep an empty folder: an empty `.gitkeep` holds it, as a draft
  like a new file, and does not open. The tree shows the folders that only drafts make, with what
  they add there: the branch does not have them, and reading them answers 404, which is not an error
  for them. A file moved, or created, in a new folder therefore shows there too.
- **Making a folder a module** (batch 6 of the big test, mock-up V3-explorateur, 8 December 2026):
  "Make it a module…", in the menu of a folder under the `src` of an application, writes its NestJS
  module, named as the generator names a module (`orders/shipping` gives `shipping.module.ts` and
  `OrdersShippingModule`), empty (`@Module({})`), and adds its class at the end of the imports of
  the nearest module above, with the import of its file. The two files are saved as drafts together.
  What is then created in the folder goes in that module: the nearest module of a new element counts
  those that drafts add, and leaves out those they delete, as the explorer shows them. The providers
  of the module above remain its own: moved, they would leave the classes that inject them, and Nest
  would no longer find them. The imports of a module hold calls (`LoggerModule.forRootAsync(…)`,
  `WorkflowsModule.forFeature(…)`): the class is added beside them, and only imports that are not a
  written list (a constant, a `...`) are refused. The folder that already has its module does not
  offer it, or says so in the dialog when the tree has not read it yet; what the module above
  refuses is said as soon as it opens, since there is nothing to type.
- **A CSV file** (batch 6 of the big test, mock-up V3-fichier-ordinaire, 7 December 2026) opens on
  the table of its rows, the first naming the columns; "Table | Source" switches to its text, where
  it is written, and the choice is remembered like that of an event. The separator is the one the
  first line carries: ",", ";" or a tab. The table stops at 1,000 rows.
- **An image or another binary file** (batch 6 of the big test, mock-up V3-fichier-ordinaire, 7
  December 2026, the route accepted by the owner the same day) opens in the middle of its panel: an
  image is drawn on a checkerboard, with its format, its size in pixels and in bytes; any other file
  says that it does not open. All have "Download", and so does a text file of more than 2 MB. Their
  bytes come from a route of their own (`GET …/repository/raw`, up to 20 MB), which the executor
  returns in base64, its client being in JSON. The blob is the ETag, and the blob read is in the
  address of the image (`sha`, which the route does not read): a page keeps one image per address,
  whatever its headers say, and a new version would otherwise be drawn like the old one. The bytes
  of a repository are not executed in the console: only the images of a closed list are shown, an
  SVG (which may carry a script) is downloaded, nothing is guessed (`nosniff`), and a page opened at
  the address is sandboxed (CSP `sandbox`).
- **Drafts of bytes** (batch 6 of the big test, 7 December 2026, the change of table accepted by the
  owner the same day): "Replace" puts in place of an image another of its type (the file keeps its
  name), of 2 MB at most like a text. A draft holds its bytes in base64 in its text, a column
  `encoding` (`utf-8` by default, `base64`) saying so, rather than a `bytea` column beside it: the
  content remains one, null for a deletion, and the routes of the drafts only change by one field.
  The commit writes them as they are (the executor receives `encoding` with the change). Bytes do
  not merge line by line: like a deletion, the draft keeps its own, and takes the head as its base
  ("Keep yours"), or is discarded ("Take the branch's"). The search does not read them. A binary
  file is thus moved, with its bytes, up to 2 MB (413 beyond). The console draws them from the
  draft, without one more route: its address is made of the bytes read (a `data:` URL, which has
  nothing to release, as a `blob:` would).
- **A Markdown file** (batch 6 of the big test, mock-up V3-fichier-ordinaire, 7 December 2026) opens
  with its preview beside its source, like the documentation of a workflow, and below it in a narrow
  panel; "Source | Side by side | Preview" shows only one, and the choice is remembered. The preview
  is the Markdown of the documentation, which now reads tables as GitHub writes them: the READMEs
  the generator writes have some. It remains a Markdown of a few things: a quotation or a heading
  beyond ### stays text, an image the link of its address.
- **The colour of the files that are not code** (batch 6 of the big test, 7 December 2026, the
  packages accepted by the owner the same day): a YAML file (`@codemirror/lang-yaml`), Markdown
  (`@codemirror/lang-markdown`, the GitHub variant, with its tables), a Dockerfile (the mode of
  `@codemirror/legacy-modes`) and an environment variables file are written in colour, with the
  tokens of the code: a key like that of JSON, a string, a comment; Markdown adds its headings in
  bold, the emphasis, its links underlined. A Dockerfile and a variables file are recognised by
  their name (`Dockerfile.dev`, `.env.example`). The variables file has a small language of our own:
  the "properties" mode of Java, the closest, cuts a value at each ":", that of a database URL
  included. The diff of "Changes" and the code blocks of a preview follow the same languages.
- **The home page of the editor** (P18 of the big test, mock-up V3-accueil, 7 December 2026),
  without an open file: the branch, whether it is the default one and which environments follow it,
  with "Change branch"; the pending changes, each opening its file, and "Open the changes"; the last
  six files opened in the project, kept by this browser like its other preferences; the state: the
  last deployment of Dev, successful or not, when and at which step, and the last checks of the
  branch, which the explorer starts; "Create"; the shortcuts to know; then the elements of the
  branch and their problems. The mock-up also said how far the branch is ahead of the one it starts
  from and the lines added and removed of each change: the API does not say the first, and the
  second would require reading each draft and its base again. "Create" only has "New workflow": the
  dialogs of a function, an event and a table do not exist yet.
- **A draft the tool does not save** (batch 6 of the big test, mock-up F-editeur-etats, 7 December
  2026): when the tool does not respond (the execution server stopped, a gateway with nothing
  behind, no response at all), the header of the file says "Not saved" and in how many seconds the
  next try comes, with "Try again" (and Ctrl S) to try at once. The queue of the draft tries again
  by itself at 2, 5 and 10 s, then every 30 s, without limit, even once the file is left; a
  following save replaces it, a discard throws it away, a merge does it first. A refusal (the branch
  has moved, a protection) is said and not tried again: it would repeat itself. What is typed stays
  in the page, not in the storage of the browser: closing the tab or reloading the page asks first.
- **The groups of fields in JSON** (batch 8 of the big test, mock-up V2-organigramme, 7 December
  2026): the body and the headers of an HTTP call, what an Emit sends and what a wait waits for are
  changed as "Fields", one by one, or as "JSON", whole, for what the fields do not say (a nested
  object, a list, a reference). Each opens on its fields when it is written field by field or has
  none yet, on its code otherwise. The JSON side writes an expression, which the writer only checks
  by reading it, as everywhere in the drawer: it is the language server that tells the names it
  reads. Empty, the group is removed, except what an Emit sends, which becomes `{}`. The columns of
  a database step stay field by field: they belong to the data drawers. The field is that of the
  drawer, without the folding or the line numbers of the mock-up: the drawer does not load
  CodeMirror.
- **The end of `run`**: "Add a part", at the bottom of the stack, writes the part before the
  `return` or the failure that ends `run`, and before the comment above it. Nothing is added after a
  `return` or a failure, nor after code that ends with one of them, a `break` or a `continue`: the
  part would never be executed. The writer refuses it, and the drawer does not offer "Add after" on
  a Return or a Fail.
- **The refusals.** What the writer could not write correctly, it refuses, with its reason in plain
  words, and the code does not change:
  - a part that is no longer where the outline read it, a code block, a part taken in another
    expression; removing a part that declares a name the code reads further on;
  - a name that is not an identifier, a reserved word, a name the class or the file already has, or
    that a variable visible at that place bears;
  - a key with a dot or that ends with a number (`#2`): the engine adds them itself, and it could be
    the full key of another part; when adding as when renaming, a key (or the name of a step as a
    method) that another part of the same block of keys already has, because the engine would number
    one of them anew and the journal of the runs in progress would no longer find it. Only a group
    opens a block of keys, not a Try, an If or a For each. When renaming again, a key written in
    code;
  - typed code (a condition, a list, a value) that is not a single expression; a duration the engine
    would not take; a failure code outside 100 to 599;
  - finally, changes that overlap, or that would leave the text more reading errors than it had. An
    unexpected error of the writer also becomes a refusal.
- **The formatting**: after the change, the API formats the file with oxfmt, the version the
  generated projects have, and the `.oxfmtrc.json` of the branch (`POST …/repository/format`, a
  `.ts` file only). Of these settings, it only keeps those that say how to write, with the old names
  of two of them that oxfmt still takes (`experimentalSortImports`, `experimentalSortPackageJson`),
  and never a file they name (`sortTailwindcss.config`). A setting that a version of oxfmt adds,
  neither kept nor set aside, makes the typecheck of the generator fail (`formatOptionsOf`). The
  code of a template (CSS, Markdown) is formatted as these settings say
  (`embeddedLanguageFormatting`), as `pnpm format` does in the project. Without settings, or with
  settings that cannot be read or that oxfmt refuses, it takes those of oxfmt.
- **The formatter, apart**: on sufficiently nested code, oxfmt overflows its native stack, which
  stops the process that runs it without an error to catch. The API therefore runs it in a process
  of its own (`Formatter`, `format-worker.ts`), without its environment or its Node options: started
  at the first file, and again after a stop, it formats one file at a time. If it stops during a
  file, it is that one that is refused: "This code is too deeply nested to be formatted." (400
  `invalid`). If it does not start, or does not respond within 10 seconds, start included, the file
  receives 503 `executor_unavailable`, and the formatter is stopped: the next file starts another. A
  guard that first measured the depth of the Lezer tree let through code that Lezer reads as less
  nested than oxfmt does (`async<T,>()=>` repeated): it is removed.
- **What the formatter says.** A file it does not format (400 `invalid`, for example for an error
  from before the change, or code too deeply nested) receives the change as the writer writes it,
  and the console says so without blocking: "Written without formatting.", followed by the reason.
  Without a formatter (the API or its formatter does not respond), the change is written likewise,
  without saying anything: it is already at the right indentation.
- **The editor takes it like typing**: a single change in the code editor, which Ctrl Z undoes; the
  draft is saved; the three views read the file again. A text set from outside (the draft merged,
  discarded, the file read again) restarts the history from itself: Ctrl Z does not undo a merge,
  and does not restore a text the draft no longer holds. While a merge of the draft is on its way,
  nothing is written in the file, in any of its panes, even opened again during it (the Code view
  and the documentation read only; the settings and the drawer disabled, what they hold kept): a
  save sent after it, made on the text from before, would undo it. The field where one is typing
  when it leaves is left first, and what it holds is merged; only the documentation that is waiting,
  with the "Link" menu open, waits for the end of the merge: the file left in the meantime loses it,
  and the console says so. The changes are written one by one. A change read before another arrives
  is carried over to the new text, even when the formatter has changed the file above and below its
  part: it is found again at its place in the outline of the formatted text. Typing in the meantime
  has it refused, to be done again. A change that arrives when its file is no longer open is saved
  in its draft, and the console says so; if it cannot be written, the console says so too.
- **The round-trip tests** become, on each workflow of the demonstration and of the examples of the
  generator: the attempts of each step change, each part that has a name is renamed, each part that
  is not code is deleted, a Sleep is added after each part, at the head of each of its blocks, at
  the head and at the end of `run`, and a step, an HTTP step and a wait are added after a step as a
  method. When the writer refuses, it is for an expected reason. Otherwise, read again after the
  formatter, the outline has this change and nothing else. The text of the writer has as many
  reading errors as before, and a deletion leaves no name read without its import or its declaration
  (`element-index/src/edit-round-trip.test.ts`). The other settings, the other kinds of parts and
  the refusals are tried one by one (`edit.test.ts`).
- **An empty If, Try or For each** stays what it is in the outline, so that a part added from the
  editor shows and can be filled.
