import "./styles.css";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { blocksOf, Markdown } from "#src/components/markdown";

describe("the documentation of a project, in Markdown", () => {
  it("reads headings, paragraphs, lists and code blocks", () => {
    expect(
      blocksOf(
        [
          "# Créer",
          "Réserve le stock,",
          "puis émet l'événement.",
          "",
          "- Refuse une quantité nulle",
          "  sur sa ligne suivante aussi",
          "- Répond la commande",
          "1. Un",
          "2. Deux",
          "```",
          "curl -X POST /orders",
          "```",
        ].join("\n"),
      ),
    ).toEqual([
      { kind: "heading", level: 1, text: "Créer" },
      { kind: "paragraph", text: "Réserve le stock, puis émet l'événement." },
      {
        kind: "list",
        ordered: false,
        items: ["Refuse une quantité nulle sur sa ligne suivante aussi", "Répond la commande"],
      },
      { kind: "list", ordered: true, items: ["Un", "Deux"] },
      { kind: "code", text: "curl -X POST /orders" },
    ]);
  });

  it("draws bold, italic, code and links, its headings under the one of its section", async () => {
    const screen = await render(
      <Markdown
        level={3}
        source={
          "# Payer\n\nEncaisse le **paiement**, *vite*, puis émet `order.paid`. [Voir](https://exemple.fr)"
        }
      />,
    );

    await expect.element(screen.getByRole("heading", { level: 3, name: "Payer" })).toBeVisible();
    expect(screen.getByText("paiement").element().tagName).toBe("STRONG");
    expect(screen.getByText("vite").element().tagName).toBe("EM");
    expect(screen.getByText("order.paid").element().tagName).toBe("CODE");
    await expect
      .element(screen.getByRole("link", { name: "Voir" }))
      .toHaveAttribute("href", "https://exemple.fr");
  });

  it("links the brackets that hold no other opening bracket, as CommonMark does", async () => {
    const screen = await render(
      <Markdown source="Voir [[la doc](https://exemple.fr) et [A](https://fr.wikipedia.org/wiki/A_(b))." />,
    );

    await expect
      .element(screen.getByRole("link", { name: "la doc", exact: true }))
      .toHaveAttribute("href", "https://exemple.fr");
    await expect
      .element(screen.getByRole("link", { name: "A", exact: true }))
      .toHaveAttribute("href", "https://fr.wikipedia.org/wiki/A_(b)");
    expect(screen.container.textContent).toBe("Voir [la doc et A.");
  });

  it("reads a long line of opening marks at once", async () => {
    for (const source of ["[".repeat(200_000), "[a](".repeat(50_000)]) {
      const start = performance.now();
      const screen = await render(<Markdown source={source} />);

      expect(performance.now() - start).toBeLessThan(1000);
      expect(screen.container.textContent).toBe(source);
      await screen.unmount();
    }
  });

  it("keeps a tag as text, and links nowhere but to the web or a mail", async () => {
    const screen = await render(
      <Markdown
        source={'<img src=x onerror="alert(1)"> [ici](javascript:alert(1)) [mail](mailto:a@b.fr)'}
      />,
    );

    expect(document.querySelector("img")).toBeNull();
    await expect.element(screen.getByText(/^<img src=x/)).toBeVisible();
    expect(screen.getByRole("link", { name: "ici" }).elements()).toEqual([]);
    await expect.element(screen.getByText("ici")).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "mail" }))
      .toHaveAttribute("href", "mailto:a@b.fr");
  });

  it("draws a link to an element of the project as the element, linked nowhere", async () => {
    const screen = await render(
      <Markdown
        source={
          "Voir [create-order](workflow:create-order), [POST /orders](route:POST:/orders) et [order.paid](event:order.paid)."
        }
      />,
    );
    await expect
      .element(screen.getByTitle("Workflow create-order"))
      .toHaveTextContent("create-order");
    await expect.element(screen.getByTitle("Route POST /orders")).toHaveTextContent("POST /orders");
    await expect.element(screen.getByTitle("Événement order.paid")).toHaveTextContent("order.paid");
    expect(screen.getByRole("link").query()).toBeNull();
  });
});
