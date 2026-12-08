import { afterEach, describe, expect, it } from "vitest";

import {
  applyPreferences,
  DEFAULT_PREFERENCES,
  getPreferences,
  PREFERENCES_KEY,
  preferencesSchema,
  rememberFile,
  resetPreferences,
  resetTablePreferences,
  setFluxFolded,
  setPreferences,
  setTablePreferences,
} from "#src/lib/preferences";

import page from "../../index.html?raw";

afterEach(() => {
  resetPreferences();
});

describe("the preferences", () => {
  it("are dark, compact and live every 5 s for a new viewer", () => {
    expect(DEFAULT_PREFERENCES).toMatchObject({
      theme: "dark",
      density: "compact",
      live: 5,
      shortcuts: true,
    });
  });

  it("grey the secondary files of the explorer for a new viewer, and for a value that does not read", () => {
    expect(DEFAULT_PREFERENCES.secondaryFiles).toBe("dimmed");
    expect(preferencesSchema.parse({ secondaryFiles: "hidden" }).secondaryFiles).toBe("hidden");
    expect(preferencesSchema.parse({ secondaryFiles: "faint" }).secondaryFiles).toBe("dimmed");
  });

  it("keep what is folded in the Flux of each project, and drop a list that does not read", () => {
    expect(DEFAULT_PREFERENCES.fluxFolded).toEqual({});
    expect(
      preferencesSchema.parse({ fluxFolded: { a: ["chain:wf:api/pay"], b: [3], c: "x" } })
        .fluxFolded,
    ).toEqual({ a: ["chain:wf:api/pay"] });

    setFluxFolded("a", ["chain:wf:api/pay"]);
    setFluxFolded("b", ["group:1"]);
    expect(getPreferences().fluxFolded).toEqual({ a: ["chain:wf:api/pay"], b: ["group:1"] });
    setFluxFolded("a", []);
    expect(getPreferences().fluxFolded).toEqual({ b: ["group:1"] });
  });

  it("keep what reads of a stored value, and take the default for the rest", () => {
    expect(
      preferencesSchema.parse({ theme: "light", density: "huge", live: 7, pageSize: 25 }),
    ).toMatchObject({ theme: "light", density: "compact", live: 5, pageSize: 25 });
  });

  it("are kept in the browser, and reset one by one or all at once", () => {
    setPreferences({ theme: "light", pageSize: 100 });
    expect(JSON.parse(localStorage.getItem(PREFERENCES_KEY)!)).toMatchObject({
      theme: "light",
      pageSize: 100,
    });

    resetPreferences(["theme"]);
    expect(getPreferences()).toMatchObject({ theme: "dark", pageSize: 100 });
    resetPreferences();
    expect(getPreferences()).toEqual(DEFAULT_PREFERENCES);
  });

  it("drop a width that does not read, and keep the others", () => {
    expect(
      preferencesSchema.parse({
        tables: { runs: { sizes: { id: 140, workflow: -3, status: "x" } } },
      }).tables.runs?.sizes,
    ).toEqual({ id: 140 });
  });

  it("keep the files opened last in each project, the latest first, once each, six at most", () => {
    for (const file of ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "b.ts", "g.ts"]) {
      rememberFile("shop", file);
    }
    rememberFile("blog", "README.md");
    expect(getPreferences().recentFiles).toEqual({
      shop: ["g.ts", "b.ts", "f.ts", "e.ts", "d.ts", "c.ts"],
      blog: ["README.md"],
    });
    expect(JSON.parse(localStorage.getItem(PREFERENCES_KEY)!).recentFiles.blog).toEqual([
      "README.md",
    ]);
  });

  it("drop a list of files that does not read, and keep the others", () => {
    expect(
      preferencesSchema.parse({
        recentFiles: { shop: ["a.ts", 3], blog: "README.md", docs: ["guide.md"] },
      }).recentFiles,
    ).toEqual({ docs: ["guide.md"] });
  });

  it("keep the layout of each table apart", () => {
    setTablePreferences("runs", { hidden: ["id"] });
    setTablePreferences("steps", { pinned: ["key"] });

    expect(getPreferences().tables).toEqual({
      runs: { order: [], hidden: ["id"], sizes: {}, pinned: [] },
      steps: { order: [], hidden: [], sizes: {}, pinned: ["key"] },
    });
  });

  it("reset the layout of one table, and keep the others and the rest", () => {
    setPreferences({ theme: "light" });
    setTablePreferences("runs", { hidden: ["id"], sizes: { id: 140 } });
    setTablePreferences("steps", { pinned: ["key"] });

    resetTablePreferences("runs");
    expect(getPreferences().tables).toEqual({
      steps: { order: [], hidden: [], sizes: {}, pinned: ["key"] },
    });
    expect(getPreferences().theme).toBe("light");
    expect(JSON.parse(localStorage.getItem(PREFERENCES_KEY)!).tables).toEqual({
      steps: { order: [], hidden: [], sizes: {}, pinned: ["key"] },
    });

    // A table with no layout of its own stays without one.
    resetTablePreferences("events");
    expect(Object.keys(getPreferences().tables)).toEqual(["steps"]);
  });

  it("load, at their defaults, in a browser that refuses the site its storage", async () => {
    // Chrome with the site « not allowed to save data », Firefox with cookies blocked: reading
    // `localStorage` itself throws.
    const own = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("The access is denied for this document.", "SecurityError");
      },
    });
    try {
      // A copy of its own: the module reads the storage as it loads.
      const url = "/src/lib/preferences.ts?blocked";
      const fresh = (await import(/* @vite-ignore */ url)) as typeof import("#src/lib/preferences");
      expect(fresh.getPreferences()).toEqual(DEFAULT_PREFERENCES);
    } finally {
      if (own) {
        Object.defineProperty(window, "localStorage", own);
      } else {
        Reflect.deleteProperty(window, "localStorage");
      }
    }
  });

  it("follow what another tab chose, and keep it when this one writes", () => {
    localStorage.setItem(
      PREFERENCES_KEY,
      JSON.stringify({ ...DEFAULT_PREFERENCES, theme: "light" }),
    );
    window.dispatchEvent(
      new StorageEvent("storage", { key: PREFERENCES_KEY, storageArea: localStorage }),
    );
    expect(getPreferences().theme).toBe("light");

    setPreferences({ sidebar: "closed" });
    expect(JSON.parse(localStorage.getItem(PREFERENCES_KEY)!)).toMatchObject({
      theme: "light",
      sidebar: "closed",
    });
  });
});

describe("the first script of index.html", () => {
  const script = /<script>([\s\S]*?)<\/script>/.exec(page)?.[1] ?? "";

  /** A page of its own, with the colour of the browser around it. */
  function blank() {
    const root = document.createElement("html");
    const color = document.createElement("meta");
    color.name = "theme-color";
    root.append(color);
    return root;
  }

  /** What it makes of the page before the app loads, on an element of its own. */
  function before(saved: string | null) {
    const root = blank();
    const storage = { getItem: () => saved };
    // oxlint-disable-next-line typescript/no-implied-eval -- the script as the page runs it, on stand-ins
    new Function("document", "localStorage", script)({ documentElement: root }, storage);
    return root;
  }

  /** What the app makes of the same value once it runs. */
  function after(saved: string | null) {
    const root = blank();
    let value: unknown = {};
    try {
      value = JSON.parse(saved ?? "{}");
    } catch {
      // The app reads what it cannot parse as nothing saved.
    }
    applyPreferences(
      preferencesSchema.parse(typeof value === "object" && value !== null ? value : {}),
      root,
    );
    return root;
  }

  it.each<[string, string | null]>([
    ["nothing saved", null],
    ["an empty value", "{}"],
    [
      "a light, comfortable, small page",
      '{"theme":"light","density":"comfort","textSize":"small"}',
    ],
    ["a large text", '{"theme":"dark","textSize":"large"}'],
    ["values that do not read", '{"theme":"system","density":"huge","textSize":7}'],
    ["null", "null"],
    ["a value that does not parse", "not json"],
  ])("applies what the app applies for %s: theme, density and text size", (_label, saved) => {
    const shown = before(saved);
    const applied = after(saved);

    expect(shown.classList.contains("dark")).toBe(applied.classList.contains("dark"));
    expect(shown.style.colorScheme).toBe(applied.style.colorScheme);
    expect(shown.dataset.density).toBe(applied.dataset.density);
    expect(shown.dataset.textSize).toBe(applied.dataset.textSize);
    expect(shown.querySelector("meta")?.content).toBe(applied.querySelector("meta")?.content);
    expect(shown.querySelector("meta")?.content).toMatch(/^#[0-9a-f]{6}$/);
  });
});
