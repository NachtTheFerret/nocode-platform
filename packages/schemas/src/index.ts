// Shared by the browser and Node, one file per subject, each exported here.
// What each kind of application can do, so that the console and the API ask it from one place.
export { APP_KINDS, familyCan, servesAdmin } from "@repo/app-kinds";
export * from "./admin";
export * from "./element-index";
export * from "./projects";
export * from "./repository";
export * from "./test-mode";
