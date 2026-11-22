/** `create-order`, `order.created`, `product_id` become `createOrder`, `orderCreated`, `productId`. */
export function camelCase(name: string) {
  return name.replace(/[-_.]+(.)/g, (_match, letter: string) => letter.toUpperCase());
}

export function pascalCase(name: string) {
  const camel = camelCase(name);
  return camel.charAt(0).toUpperCase() + camel.slice(1);
}

// Everything the generated code names by itself holds a capital letter, and the ids of steps and
// loop variables are in snake_case: a step can neither hide these names nor be hidden by them.
// No suffix of `local` ends another, so steps whose ids differ in camelCase never share a local;
// `generate` refuses two step ids of a workflow that share it, such as `items_1` and `items1`.

export const tableVariable = (id: string) => `${camelCase(id)}Table`;
export const eventVariable = (id: string) => `${camelCase(id)}Event`;
export const blockVariable = (id: string) => `${camelCase(id)}Block`;

/** What holds a step's own value before it is returned, and its context in a block. */
export const local = (stepId: string, suffix: string) => `${camelCase(stepId)}${suffix}`;

/**
 * The class of a workflow. A version kept for the runs under way ends with its number
 * (`FulfillOrderWorkflowV1`): no id gives that, so `fulfill-order-v1` stays free.
 */
export function workflowClass(id: string, keptVersion?: number) {
  return `${pascalCase(id)}Workflow${keptVersion === undefined ? "" : `V${keptVersion}`}`;
}

/**
 * Orders text by code unit, as `toSorted()` does: `localeCompare` would follow the language of the
 * machine, and two machines would generate the same definition in two orders.
 */
export const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** `order.created` → `order-created`: event ids have no dash, so two never share a file. */
export const eventFile = (id: string) => id.replaceAll(".", "-");

/** The name of a workflow file, before its suffix: `ship-order`, or `ship-order.v1` for a kept version. */
export function workflowFile(id: string, keptVersion?: number) {
  return keptVersion === undefined ? id : `${id}.v${keptVersion}`;
}
