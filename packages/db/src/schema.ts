// The tables of the project, one file each in tables/, exported here for drizzle-kit. The empty
// export keeps this file a module while there is no table.
// oxlint-disable-next-line typescript/no-useless-empty-export
export {};
export * from "./tables/orders";
export * from "./tables/products";
// feature:workflow
// Its tables live with the engine, and share these migrations.
export * from "@repo/workflow/tables";
// end feature:workflow
