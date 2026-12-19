import { describe, expect, it } from "vitest";

import {
  diagnosis,
  isClientError,
  problemOf,
  retryUnlessEnvironment,
  roleOf,
  runStatus,
} from "#src/lib/runs";
import { run } from "#src/test-fixtures";

const now = Date.parse("2026-11-10T12:00:00.000Z");
const before = (ms: number) => new Date(now - ms).toISOString();

describe("roleOf", () => {
  it("reads the role the project gives, or the key of a project of revision 0", () => {
    expect(roleOf({ key: "label", kind: "step", role: "emit" })).toBe("emit");
    expect(roleOf({ key: "undo:reserve", kind: "step" })).toBe("undo");
    expect(roleOf({ key: "label.emit:order.labelled#1", kind: "step" })).toBe("emit");
    expect(roleOf({ key: "emit:order.created#2", kind: "step" })).toBe("emit");
    expect(roleOf({ key: "nap", kind: "sleep" })).toBe("sleep");
    // Dots in a key are a path of steps, not an emission.
    expect(roleOf({ key: "notify.3.send_mail", kind: "step" })).toBe("step");
  });
});

describe("retryUnlessEnvironment", () => {
  it("retries what may pass on a retry: no answer, a failure of the platform", () => {
    expect(retryUnlessEnvironment(0, new TypeError("Failed to fetch"))).toBe(true);
    expect(retryUnlessEnvironment(0, { status: 503 })).toBe(true);
    expect(retryUnlessEnvironment(0, { status: 502, info: {} })).toBe(true);
    expect(retryUnlessEnvironment(3, { status: 503 })).toBe(false);
  });

  it("never retries what the platform or the environment refused: it would refuse it again", () => {
    expect(retryUnlessEnvironment(0, { status: 404 })).toBe(false);
    expect(retryUnlessEnvironment(0, { status: 400 })).toBe(false);
    expect(retryUnlessEnvironment(0, { status: 424, info: { problem: "refused" } })).toBe(false);
  });
});

// Cloudflare puts its page in place of a 502: the problem was lost (test of 2026-12-15, L17).
describe("the answer about an environment that failed", () => {
  it("gives its problem, and is no refusal of the request: a run that may exist is not said gone", () => {
    const failed = { status: 424, info: { problem: "unreachable" } };
    expect(problemOf(failed)).toBe("unreachable");
    expect(isClientError(failed)).toBe(false);
    expect(isClientError({ status: 404 })).toBe(true);
  });

  it("is told from a gateway with nothing behind it, which says no problem", () => {
    expect(problemOf({ status: 502, info: {} })).toBeUndefined();
    expect(isClientError({ status: 502 })).toBe(false);
  });
});

describe("diagnosis", () => {
  it("says where a failed run failed, with the message of its step", () => {
    expect(diagnosis(run, now)?.text).toBe("Échoué à l'étape label après 3 essais : answered 500");
  });

  it("says what the application did to a run cut too many times in a row (L8)", () => {
    const error = { name: "InterruptedError", message: "interrupted 3 times" };
    const steps = run.steps.map((step) =>
      step.key === "label" ? { ...step, attempts: 1, interruptions: 2, error } : step,
    );
    expect(diagnosis({ ...run, steps, error }, now)?.text).toBe(
      "Échoué à l'étape label après 1 essai : l'application s'est arrêtée ou figée 3 fois de suite pendant cette étape. Le moteur ne la relance plus : corrigez son code, puis réessayez.",
    );
    expect(diagnosis({ ...run, steps: [], error }, now)?.text).toBe(
      "Échoué : l'application s'est arrêtée ou figée plusieurs fois de suite en dehors des étapes. Le moteur ne relance plus ce run : corrigez le code du workflow, puis réessayez.",
    );
  });

  it("says why its error came, from its causes: a code of the network in words (J29)", () => {
    const failed = (cause: unknown) => ({
      ...run,
      steps: run.steps.map((step) =>
        step.key === "label"
          ? { ...step, error: { name: "TypeError", message: "fetch failed" } }
          : step,
      ),
      error: { name: "TypeError", message: "fetch failed", cause },
    });
    const lookup = {
      name: "Error",
      code: "ENOTFOUND",
      message: "getaddrinfo ENOTFOUND chef.invalid",
    };
    expect(diagnosis(failed(lookup), now)?.text).toBe(
      "Échoué à l'étape label après 3 essais : fetch failed — adresse introuvable (getaddrinfo ENOTFOUND chef.invalid)",
    );
    // The deepest cause that has a code says it; a code it does not know, as it is.
    const deep = { name: "Error", message: "socket", cause: { ...lookup, code: "EPROTO" } };
    expect(diagnosis(failed(deep), now)?.text).toBe(
      "Échoué à l'étape label après 3 essais : fetch failed — EPROTO : getaddrinfo ENOTFOUND chef.invalid",
    );
    expect(diagnosis(failed({ message: "the disk is full" }), now)?.text).toBe(
      "Échoué à l'étape label après 3 essais : fetch failed — the disk is full",
    );
  });

  it("says what Postgres refused in words, in place of the statement Drizzle names (J37)", () => {
    const query = 'Failed query: insert into "invoices" ("id", "number") values (default, $1)';
    const refused = (cause: Record<string, string>) => ({
      ...run,
      steps: run.steps.map((step) =>
        step.key === "label" ? { ...step, error: { name: "Error", message: query } } : step,
      ),
      error: { name: "Error", message: query, cause: { name: "error", ...cause } },
    });
    const says = (cause: Record<string, string>) => diagnosis(refused(cause), now)?.text;

    expect(
      says({
        code: "23505",
        message: 'duplicate key value violates unique constraint "invoices_number_unique"',
        detail: "Key (number)=(F-CH-01A2716F) already exists.",
        table: "invoices",
      }),
    ).toBe(
      "Échoué à l'étape label après 3 essais : Valeur déjà prise pour number : une autre ligne de invoices l'a déjà.",
    );
    expect(
      says({
        code: "23503",
        message:
          'insert or update on table "visits" violates foreign key constraint "visits_site_id_fk"',
        detail: 'Key (site_id)=(0190) is not present in table "sites".',
        table: "visits",
      }),
    ).toBe("Échoué à l'étape label après 3 essais : site_id ne renvoie à aucune ligne de sites.");
    // A row deleted that others point to: pg gives as its table the one that points.
    expect(
      says({
        code: "23503",
        message:
          'update or delete on table "sites" violates foreign key constraint "visits_site_id_fk" on table "visits"',
        detail: 'Key (id)=(0190) is still referenced from table "visits".',
        table: "visits",
      }),
    ).toBe(
      "Échoué à l'étape label après 3 essais : Des lignes de visits renvoient encore à cette ligne de sites.",
    );
    // Without its detail, from its message, as the tab Données says it.
    expect(
      says({
        code: "23502",
        message: 'null value in column "name" of relation "sites" violates not-null constraint',
      }),
    ).toBe("Échoué à l'étape label après 3 essais : name est obligatoire : donnez-lui une valeur.");
    // A code it has no words for: as Postgres says it.
    expect(says({ code: "42P01", message: 'relation "nowhere" does not exist' })).toBe(
      'Échoué à l\'étape label après 3 essais : 42P01 : relation "nowhere" does not exist',
    );
  });

  it("says a run due and not taken, which no worker of its app runs", () => {
    const due = { ...run, status: "pending" as const, wakeAt: before(2 * 60_000), steps: [] };
    expect(diagnosis(due, now)).toEqual({
      tone: "warning",
      text: expect.stringMatching(/^Dû il y a 2 minutes et pas encore pris/),
    });
  });

  it("says who holds a running run, at which step, and a lease that expired", () => {
    const running = {
      ...run,
      status: "running" as const,
      leaseOwner: "worker-9",
      leaseUntil: before(30_000),
      steps: [{ ...run.steps[1]!, status: "running", finishedAt: null }],
    };
    expect(diagnosis(running, now)?.text).toMatch(
      /^Pris par worker-9 à l'étape label, essai 3, mais son bail a expiré il y a 30 secondes/,
    );
  });

  it("says until when a run waits, and that it goes on with null", () => {
    const waiting = {
      ...run,
      status: "waiting" as const,
      wakeAt: new Date(now + 7 * 86_400_000).toISOString(),
      steps: [
        { ...run.steps[0]!, key: "delivered", kind: "wait", status: "pending", finishedAt: null },
      ],
    };
    expect(diagnosis(waiting, now)?.text).toMatch(
      /^Attend un événement \(étape delivered\) ; abandonne le .*, dans 7 jours, et continue alors avec null\.$/,
    );
  });

  it("says a run in the queue that is not late will be taken", () => {
    const queued = { ...run, status: "pending" as const, wakeAt: null, steps: [] };
    expect(diagnosis(queued, now)).toEqual({
      tone: "neutral",
      text: "En file : un worker va le prendre.",
    });
  });

  it("says whose turn a run of a workflow that runs one at a time waits for (K19)", () => {
    const behind = {
      id: "01a271a3-0000-7000-8000-000000000001",
      status: "sleeping" as const,
      createdAt: before(60_000),
    };
    const says = (turn: typeof run.turn) =>
      diagnosis({ ...run, status: "pending", wakeAt: null, steps: [], turn }, now);

    expect(says({ value: '"van"', behind })).toEqual({
      tone: "neutral",
      text: 'Attend son tour derrière le run 01a271a3…0001, pas encore fini (en sommeil) : les runs de même valeur ("van") vont un par un.',
    });
    // Nobody but a person moves the run ahead.
    expect(says({ value: "12", behind: { ...behind, status: "paused" } })?.tone).toBe("warning");
    // A workflow HTTP has no run; a long value is known by its hash.
    expect(says({ value: `sha256:${"a".repeat(64)}`, behind: null })?.text).toBe(
      "Attend son tour derrière une demande en cours : les runs de même valeur vont un par un.",
    );
    expect(says({ value: "", behind })?.text).toBe(
      "Attend son tour : les runs de ce workflow vont un par un, et le run 01a271a3…0001, pas encore fini (en sommeil), passe avant lui.",
    );
  });

  it("names the worker of a lease without its claim, and until when it holds the run", () => {
    const running = {
      ...run,
      status: "running" as const,
      // As the engine writes it: `<worker>:<claim>`.
      leaseOwner: "worker-9:3f2a",
      leaseUntil: new Date(now + 30_000).toISOString(),
      steps: [{ ...run.steps[1]!, status: "running", finishedAt: null }],
    };
    expect(diagnosis(running, now, "utc")).toEqual({
      tone: "info",
      text: expect.stringMatching(
        /^En cours par worker-9 à l'étape label, essai 3 ; bail jusqu'à .*12:00:30.*\.$/,
      ),
    });
  });

  // Between two attempts of a step, the run sleeps as the engine says it: the banner said
  // « Dort (étape prevenir) », as for a step « Dormir » (test of 2026-12-13, J31).
  it("says a run between two attempts of a step waits for the next one, not that it sleeps (J31)", () => {
    const retrying = {
      ...run,
      status: "sleeping" as const,
      wakeAt: new Date(now + 5_000).toISOString(),
      steps: [
        run.steps[0]!,
        {
          ...run.steps[1]!,
          status: "pending",
          attempts: 2,
          finishedAt: null,
          error: { name: "TypeError", message: "fetch failed" },
        },
      ],
    };
    expect(diagnosis(retrying, now, "utc")).toEqual({
      tone: "neutral",
      text: expect.stringMatching(
        /^Prochain essai de l'étape label dans 5 secondes \(essai 3, à .*12:00:05.*\) : l'essai 2 a échoué, fetch failed\.$/,
      ),
    });
    expect(diagnosis({ ...retrying, wakeAt: before(2 * 60_000) }, now)).toEqual({
      tone: "warning",
      text: "Son essai 3 de l'étape label aurait dû partir il y a 2 minutes : réveil en retard.",
    });
  });

  it("says a run that sleeps until when, and one that should have woken up", () => {
    const nap = {
      ...run.steps[0]!,
      key: "nap",
      kind: "sleep",
      status: "pending",
      finishedAt: null,
    };
    const sleeping = {
      ...run,
      status: "sleeping" as const,
      wakeAt: new Date(now + 3_600_000).toISOString(),
      steps: [nap],
    };
    expect(diagnosis(sleeping, now, "utc")).toEqual({
      tone: "neutral",
      text: expect.stringMatching(/^Dort \(étape nap\) jusqu'au .*13:00.*, dans 1 heure\.$/),
    });
    expect(diagnosis({ ...sleeping, wakeAt: before(2 * 60_000) }, now)).toEqual({
      tone: "warning",
      text: "Aurait dû se réveiller il y a 2 minutes : réveil en retard.",
    });
  });

  // « Relancer » is another action, which makes a new run: the button is « Reprendre » (test of
  // 2026-12-13, J28).
  it("says a paused run waits to be resumed, as its button says (J28)", () => {
    expect(diagnosis({ ...run, status: "paused" }, now)).toEqual({
      tone: "warning",
      text: "En pause : il continue quand on le reprend.",
    });
  });

  it("says a blocked run waits for the code of its version, and how it ends (ADR 0022)", () => {
    expect(diagnosis({ ...run, status: "blocked", version: 3 }, now)).toEqual({
      tone: "danger",
      text: "Bloqué : la version 3 de ce workflow n'est dans le code d'aucune instance en marche. Il repart seul quand une instance qui la garde démarre ; sinon, annulez-le.",
    });
    expect(runStatus("blocked")).toEqual({ label: "Bloqué · version absente", tone: "danger" });
  });

  it("says a cancelled run, with its message when it has one", () => {
    expect(diagnosis({ ...run, status: "cancelled", error: null }, now)).toEqual({
      tone: "neutral",
      text: "Annulé.",
    });
    expect(
      diagnosis(
        { ...run, status: "cancelled", error: { name: "Cancelled", message: "par l'opérateur" } },
        now,
      )?.text,
    ).toBe("Annulé : par l'opérateur");
  });

  it("says a run that failed outside of its steps with its own message, or that it has none", () => {
    const steps = run.steps.filter((step) => step.status !== "failed");
    expect(diagnosis({ ...run, steps }, now)).toEqual({
      tone: "danger",
      text: "Échoué : POST https://carrier.example/labels answered 500",
    });
    expect(diagnosis({ ...run, steps, error: null }, now)?.text).toBe("Échoué : sans message");
  });

  it("has nothing to say of a run that completed", () => {
    expect(diagnosis({ ...run, status: "completed" }, now)).toBeNull();
  });
});
