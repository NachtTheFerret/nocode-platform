/**
 * The database of the tests: that of `url`, named with `_test` (app → app_test). The tests
 * write in it, the developer's data stays in the other; `pnpm bootstrap` creates it, and
 * `db:migrate:test` migrates it.
 */
export function testDatabaseUrl(url: string) {
  const parsed = new URL(url);
  const name = decodeURIComponent(parsed.pathname.slice(1));
  if (!name || name.endsWith("_test")) {
    return url;
  }
  parsed.pathname = `/${encodeURIComponent(`${name}_test`)}`;
  return parsed.toString();
}
