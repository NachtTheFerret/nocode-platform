import { describe, expect, it } from "vitest";

import { postgresRefusal, type WrittenTable } from "#src/lib/postgres-words";

const works: WrittenTable = {
  name: "works",
  foreignKeys: [
    { columns: ["client_id"], table: "clients", foreignColumns: ["id"] },
    { columns: ["client_id_2"], table: "clients", foreignColumns: ["id"] },
    { columns: ["site", "lot"], table: "lots", foreignColumns: ["site", "number"] },
  ],
};

/** The refusal of a value that points at no row, under a constraint. */
const pointsAtNothing = (constraint: string) =>
  `insert or update on table "works" violates foreign key constraint "${constraint}"`;

// The refusal named the constraint, not the column (gardening test of 2026-12-13).
describe("a foreign key refused, said by its columns", () => {
  it("knows the names Drizzle and Postgres give a constraint", () => {
    expect(postgresRefusal(pointsAtNothing("works_client_id_clients_id_fk"), works)).toBe(
      "client_id ne renvoie à aucune ligne de clients.",
    );
    expect(postgresRefusal(pointsAtNothing("works_client_id_clients_id_fkey"), works)).toBe(
      "client_id ne renvoie à aucune ligne de clients.",
    );
    expect(postgresRefusal(pointsAtNothing("works_client_id_2_fkey"), works)).toBe(
      "client_id_2 ne renvoie à aucune ligne de clients.",
    );
    expect(postgresRefusal(pointsAtNothing("works_site_lot_lots_site_number_fk"), works)).toBe(
      "site, lot ne renvoient à aucune ligne de lots.",
    );
  });

  it("knows a name Postgres cut at 63 bytes", () => {
    const long: WrittenTable = {
      name: "interventions_planifiees",
      foreignKeys: [
        {
          columns: ["responsable_principal_du_chantier"],
          table: "employes",
          foreignColumns: ["id"],
        },
      ],
    };
    const cut = "interventions_planifiees_responsable_principal_du_chantier_employes_id_fk".slice(
      0,
      63,
    );
    expect(
      postgresRefusal(
        `insert or update on table "interventions_planifiees" violates foreign key constraint "${cut}"`,
        long,
      ),
    ).toBe("responsable_principal_du_chantier ne renvoie à aucune ligne de employes.");
  });

  it("says the constraint of a key it does not know, or with no table given", () => {
    expect(postgresRefusal(pointsAtNothing("custom_name"), works)).toBe(
      "Une valeur renvoie à une ligne qui n'existe pas dans la table liée (custom_name).",
    );
    expect(postgresRefusal(pointsAtNothing("works_client_id_clients_id_fk"))).toBe(
      "Une valeur renvoie à une ligne qui n'existe pas dans la table liée (works_client_id_clients_id_fk).",
    );
  });
});
