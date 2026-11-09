import { z } from "zod";

interface DefinedBlock {
  name: string;
  input: z.ZodType;
  output: z.ZodType;
}

interface BlockDocument {
  id: string;
  version: number;
  module?: string;
  label: string;
  input: unknown;
  output: unknown;
}

/**
 * The copy of a block the editor reads, so that it never has to run the code of a project.
 * `module`: that of the folder the block is in, none at the root.
 */
export function blockDocument(
  id: string,
  block: DefinedBlock,
  previous?: BlockDocument,
  module?: string,
): BlockDocument {
  const input = z.toJSONSchema(block.input);
  const output = z.toJSONSchema(block.output);
  const unchanged =
    previous !== undefined &&
    previous.label === block.name &&
    JSON.stringify(previous.input) === JSON.stringify(input) &&
    JSON.stringify(previous.output) === JSON.stringify(output);
  return {
    id,
    version: previous ? previous.version + (unchanged ? 0 : 1) : 1,
    ...(module === undefined ? {} : { module }),
    label: block.name,
    input,
    output,
  };
}
