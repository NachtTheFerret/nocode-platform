/** `create-order`, `order.created`, `product_id` become `createOrder`, `orderCreated`, `productId`. */
export function camelCase(name: string) {
  return name.replace(/[-_.]+(.)/g, (_match, letter: string) => letter.toUpperCase());
}

export function pascalCase(name: string) {
  const camel = camelCase(name);
  return camel.charAt(0).toUpperCase() + camel.slice(1);
}

// Everything the generated code names by itself holds a capital letter: the ids of a definition
// are in snake_case, so a step can neither hide these names nor be hidden by them.

export const tableVariable = (id: string) => `${camelCase(id)}Table`;
export const eventVariable = (id: string) => `${camelCase(id)}Event`;
export const blockVariable = (id: string) => `${camelCase(id)}Block`;

/** What holds a step's own value before it is returned, and its context in a block. */
export const local = (stepId: string, suffix: string) => `${camelCase(stepId)}${suffix}`;

/** Only the versions kept for the runs under way have a suffix. */
export function workflowVariable(id: string, keptVersion?: number) {
  return `${camelCase(id)}${keptVersion === undefined ? "" : `V${keptVersion}`}Workflow`;
}

/** The file of a workflow, without its extension. */
export function workflowFile(id: string, keptVersion?: number) {
  return keptVersion === undefined ? id : `${id}.v${keptVersion}`;
}
