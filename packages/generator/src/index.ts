export { blockDocument } from "./blocks";
export { type BreakingChange, compareEvents, compareWorkflows } from "./compare";
export {
  DefinitionError,
  generate,
  type GeneratedApp,
  type GeneratedFile,
  type Generation,
  type Versions,
} from "./generate";
export { BASE, type BaseOptions, baseOf, generateMonorepo, projectName } from "./monorepo";
export {
  blockFolders,
  blockFoldersOf,
  formatFiles,
  generateInto,
  type GenerationState,
  mergeFile,
  mergeGeneration,
  type MergeResult,
} from "./project";
export { readDefinition } from "./read";
