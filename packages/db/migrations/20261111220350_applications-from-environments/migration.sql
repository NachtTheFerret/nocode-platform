-- Written by hand (drizzle-kit generate --custom), the one exception to generated migrations: the
-- owner approved it on 2026-11-11 (docs/decisions/0017-applications.md). drizzle-kit adds and
-- drops columns; it cannot move rows.
--
-- Every project gets an identifier for the addresses of the console, every environment one within
-- its project. What an environment held, the address and the sealed key of one of its APIs,
-- becomes the deployment of an application « API principale » (`api`) of its project, with the id
-- of the environment: a key sealed for `${environment id}\n${url}` opens for the deployment as it
-- is. slug_of mirrors slugOf of @repo/schemas; apps/api/src/projects/migration.test.ts checks that
-- the two agree.
CREATE FUNCTION pg_temp.slug_of(name text, fallback text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN s = '' THEN fallback
    WHEN s ~ '^[0-9]' THEN trim(both '-' FROM left(fallback || '-' || s, 50))
    ELSE s
  END
  FROM (
    SELECT trim(both '-' FROM left(trim(both '-' FROM regexp_replace(lower(
      replace(replace(replace(replace(replace(
        regexp_replace(normalize(name, NFD), '[̀-ͯ]', '', 'g'),
        'Œ', 'oe'), 'œ', 'oe'), 'Æ', 'ae'), 'æ', 'ae'), 'ß', 'ss')
    ), '[^a-z0-9]+', '-', 'g')), 50)) AS s
  ) AS cleaned
$$;
--> statement-breakpoint
DO $$
DECLARE
  r record;
  base text;
  candidate text;
  n int;
BEGIN
  -- In the order they were made: the oldest keeps the identifier, the next ones get -2, -3…
  FOR r IN SELECT id, name FROM projects ORDER BY created_at, id LOOP
    base := pg_temp.slug_of(r.name, 'projet');
    candidate := base;
    n := 1;
    WHILE candidate = 'new' OR EXISTS (SELECT 1 FROM projects WHERE slug = candidate) LOOP
      n := n + 1;
      candidate := rtrim(left(base, 49 - length(n::text)), '-') || '-' || n;
    END LOOP;
    UPDATE projects SET slug = candidate WHERE id = r.id;
  END LOOP;
  FOR r IN SELECT id, project_id, name FROM environments ORDER BY created_at, id LOOP
    base := pg_temp.slug_of(r.name, 'environnement');
    candidate := base;
    n := 1;
    WHILE candidate = 'new' OR EXISTS (
      SELECT 1 FROM environments WHERE project_id = r.project_id AND slug = candidate
    ) LOOP
      n := n + 1;
      candidate := rtrim(left(base, 49 - length(n::text)), '-') || '-' || n;
    END LOOP;
    UPDATE environments SET slug = candidate WHERE id = r.id;
  END LOOP;
END
$$;
--> statement-breakpoint
INSERT INTO "applications" ("project_id", "slug", "name", "type", "created_at")
  SELECT p."id", 'api', 'API principale', 'api', p."created_at"
  FROM "projects" p
  WHERE EXISTS (SELECT 1 FROM "environments" e WHERE e."project_id" = p."id");
--> statement-breakpoint
INSERT INTO "deployments"
  ("id", "project_id", "environment_id", "application_id", "url", "admin_key", "key_set_at", "created_at")
  SELECT e."id", e."project_id", e."id", a."id", e."url", e."admin_key", e."created_at", e."created_at"
  FROM "environments" e
  JOIN "applications" a ON a."project_id" = e."project_id" AND a."slug" = 'api';
