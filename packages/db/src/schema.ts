// The tables of the project, one file each in tables/, exported here for drizzle-kit.
export * from "./tables/environments";
export * from "./tables/projects";
// feature:workflow
// Its tables live with the engine, and share these migrations.
export * from "@repo/workflow/tables";
// end feature:workflow
