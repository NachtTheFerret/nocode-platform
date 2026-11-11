import { describe, expect, it } from "vitest";

import { ago, diagnosis, duration, retryUnlessEnvironment, roleOf } from "#src/lib/runs";
import { run } from "#src/test-fixtures";

const now = Date.parse("2026-11-10T12:00:00.000Z");
const before = (ms: number) => new Date(now - ms).toISOString();

describe("ago", () => {
  it("says a moment in the unit that suits it", () => {
    expect(ago(before(30_000), now)).toBe("il y a 30 secondes");
    expect(ago(before(3 * 60_000), now)).toBe("il y a 3 minutes");
    expect(ago(before(2 * 3_600_000), now)).toBe("il y a 2 heures");
    expect(ago(null, now)).toBe("—");
  });

  it("goes to the next unit once rounded up to it", () => {
    expect(ago(before(59_600), now)).toBe("il y a 1 minute");
    expect(ago(before(59.6 * 60_000), now)).toBe("il y a 1 heure");
  });
});

describe("duration", () => {
  it("says a duration in the unit that suits it", () => {
    expect(duration(before(40), before(0))).toBe("40 ms");
    expect(duration(before(1200), before(0))).toBe("1,2 s");
    expect(duration(before(65 * 60_000), before(0))).toBe("1 h 5 min");
    expect(duration(before(3 * 60_000), null, now)).toBe("3 min");
  });

  it("goes to the next unit once rounded up to it", () => {
    expect(duration(before(59_960), before(0))).toBe("1 min");
  });
});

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
    expect(retryUnlessEnvironment(0, { status: 502, info: { problem: "refused" } })).toBe(false);
  });
});

describe("diagnosis", () => {
  it("says where a failed run failed, with the message of its step", () => {
    expect(diagnosis(run, now)?.text).toBe("Échoué à l'étape label après 3 essais : answered 500");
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

  it("has nothing to say of a run that completed", () => {
    expect(diagnosis({ ...run, status: "completed" }, now)).toBeNull();
  });
});
