import { StreamLanguage, type StreamParser } from "@codemirror/language";
import { dockerFile } from "@codemirror/legacy-modes/mode/dockerfile";
import { pgSQL } from "@codemirror/legacy-modes/mode/sql";

// The files that are not code and that no Lezer grammar reads: an environment file, a Dockerfile.
// CodeMirror reads them a line at a time, as stream languages. Loaded with the editor only.

/**
 * A file of environment variables (`.env`, `.env.example`): `KEY=value` lines, `export` before a
 * name, `#` comments, alone or after a value. Its names and values take the tags of JSON's keys and
 * strings, so that they have the same colours. A value runs to the end of its line, `:` and `=`
 * included, which the mode of Java's properties, the nearest of CodeMirror's, would cut.
 */
const env: StreamParser<{ value: boolean }> = {
  name: "env",
  startState: () => ({ value: false }),
  token(stream, state) {
    if (stream.sol()) state.value = false;
    if (stream.eatSpace()) return null;
    if (stream.peek() === "#") {
      stream.skipToEnd();
      return "comment";
    }
    if (state.value) {
      const quote = stream.peek();
      if (quote === '"' || quote === "'") {
        stream.next();
        let escaped = false;
        for (let next = stream.next(); next !== undefined; next = stream.next()) {
          if (next === quote && !escaped) break;
          escaped = !escaped && next === "\\";
        }
      } else {
        stream.match(/^\S+/);
      }
      return "string";
    }
    if (stream.match(/^export(?=\s)/)) return "keyword";
    if (stream.eat("=")) {
      state.value = true;
      return null;
    }
    stream.match(/^[^=\s#]+/);
    return "propertyName";
  },
};

export const envLanguage = StreamLanguage.define(env);

/** A Dockerfile: its instructions are keywords, then strings, numbers and comments. */
export const dockerfileLanguage = StreamLanguage.define(dockerFile);

/** A migration of the project (`migration.sql`): PostgreSQL, as drizzle-kit writes it. */
export const sqlLanguage = StreamLanguage.define(pgSQL);
