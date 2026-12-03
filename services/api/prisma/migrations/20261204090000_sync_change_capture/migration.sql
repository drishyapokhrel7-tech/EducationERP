-- Change capture for desktop sync (docs/DESKTOP.md). The same migration
-- runs on the cloud database and on every desktop's own Postgres.
--
-- Every insert, update and delete on a synced table adds one row to
-- _sync_changes: which row, whether it now exists ('U') or is gone ('D'),
-- which organization it belongs to (NULL = shared catalogue such as
-- permissions and system roles) and its origin. Origin is NULL for writes
-- made by this database's own users, or the sync device id when the sync
-- service applied the row on a device's behalf, so a change is never sent
-- back to the device it came from.

CREATE TABLE "_sync_changes" (
    "seq" BIGSERIAL NOT NULL,
    "tableName" TEXT NOT NULL,
    "rowId" TEXT NOT NULL,
    "op" CHAR(1) NOT NULL,
    "organizationId" TEXT,
    "origin" TEXT,
    "changedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT "_sync_changes_pkey" PRIMARY KEY ("seq")
);
CREATE INDEX "_sync_changes_organizationId_seq_idx" ON "_sync_changes"("organizationId", "seq");
CREATE INDEX "_sync_changes_tableName_rowId_seq_idx" ON "_sync_changes"("tableName", "rowId", "seq");

-- Desktops linked to an organization. The device token is stored hashed.
CREATE TABLE "sync_devices" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "platform" TEXT,
    "tokenHash" TEXT NOT NULL,
    "linkedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    CONSTRAINT "sync_devices_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "sync_devices_organizationId_idx" ON "sync_devices"("organizationId");
ALTER TABLE "sync_devices" ADD CONSTRAINT "sync_devices_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Both sides changed the same row while a desktop was offline. The newer
-- change was kept; the other one is kept here so nothing is lost silently.
CREATE TABLE "sync_conflicts" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "tableName" TEXT NOT NULL,
    "rowId" TEXT NOT NULL,
    "kept" TEXT NOT NULL,
    "keptRow" JSONB,
    "discardedRow" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    CONSTRAINT "sync_conflicts_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "sync_conflicts_organizationId_idx" ON "sync_conflicts"("organizationId");
ALTER TABLE "sync_conflicts" ADD CONSTRAINT "sync_conflicts_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same tenant isolation as every other organization table.
ALTER TABLE "sync_devices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sync_devices" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sync_devices"
  USING ("organizationId" = current_setting('app.current_organization_id', true))
  WITH CHECK ("organizationId" = current_setting('app.current_organization_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON "sync_devices" TO app_runtime;

ALTER TABLE "sync_conflicts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sync_conflicts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sync_conflicts"
  USING ("organizationId" = current_setting('app.current_organization_id', true))
  WITH CHECK ("organizationId" = current_setting('app.current_organization_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON "sync_conflicts" TO app_runtime;

-- The change log spans organizations; the sync service always filters it
-- by the device's organization. It is written only by the trigger below.
GRANT SELECT ON "_sync_changes" TO app_runtime;

-- Records one change. Runs as the function owner so the parent lookup
-- (for tables without their own organizationId) is not limited by the
-- caller's row-level security. TG_ARGV[0] says how to find the row's
-- organization: 'org' (its organizationId column), 'self' (the
-- organizations table itself), 'parent' (TG_ARGV[1] is the foreign key
-- column, TG_ARGV[2] the parent table) or 'global'.
CREATE FUNCTION "_sync_capture"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r jsonb;
  org text;
BEGIN
  IF TG_OP = 'DELETE' THEN r := to_jsonb(OLD); ELSE r := to_jsonb(NEW); END IF;
  IF TG_ARGV[0] = 'org' THEN
    org := r->>'organizationId';
  ELSIF TG_ARGV[0] = 'self' THEN
    org := r->>'id';
  ELSIF TG_ARGV[0] = 'parent' THEN
    EXECUTE format('SELECT "organizationId" FROM %I WHERE id = $1', TG_ARGV[2]) INTO org USING r->>TG_ARGV[1];
  ELSE
    org := NULL;
  END IF;
  INSERT INTO "_sync_changes" ("tableName", "rowId", "op", "organizationId", "origin")
  VALUES (TG_TABLE_NAME, r->>'id', CASE WHEN TG_OP = 'DELETE' THEN 'D' ELSE 'U' END, org,
          NULLIF(current_setting('app.sync_origin', true), ''));
  RETURN NULL;
END;
$$;

-- Re-sends a row to every device on its next pull. The sync service calls
-- this when it keeps the cloud's version in a conflict: the device that
-- lost may have skipped that row's earlier change, so it needs a new one.
CREATE FUNCTION "_sync_requeue"(p_table text, p_row_id text, p_org text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO "_sync_changes" ("tableName", "rowId", "op", "organizationId", "origin")
  VALUES (p_table, p_row_id,
          CASE WHEN EXISTS (SELECT 1 FROM "_sync_changes" c
                            WHERE c."tableName" = p_table AND c."rowId" = p_row_id AND c.op = 'D'
                              AND c.seq = (SELECT max(seq) FROM "_sync_changes" m
                                           WHERE m."tableName" = p_table AND m."rowId" = p_row_id))
               THEN 'D' ELSE 'U' END,
          p_org, NULL);
$$;
REVOKE ALL ON FUNCTION "_sync_requeue"(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "_sync_requeue"(text, text, text) TO app_runtime;

-- Puts the capture trigger on every synced table. Idempotent: any
-- migration that adds a table must end with SELECT "_sync_install_triggers"();
-- (the desktop also calls it after applying migrations).
CREATE FUNCTION "_sync_install_triggers"() RETURNS integer
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  t record;
  args text;
  n integer := 0;
  -- Never synced: per-database state (sign-in sessions, CAPTCHAs, one-time
  -- codes, caches), platform-wide tables, the sync tables themselves, and
  -- face_embeddings (pgvector on the cloud, real[] on a desktop without it).
  excluded text[] := ARRAY[
    '_prisma_migrations', '_sync_changes', 'sync_devices', 'sync_conflicts',
    'sessions', 'captchas', 'email_verification_codes', 'password_reset_codes',
    'isbn_lookup_cache', 'lead_submissions', 'lead_verification_codes',
    'marketing_partners', 'platform_admins', 'face_embeddings'];
BEGIN
  FOR t IN
    SELECT c.relname AS name,
           EXISTS (SELECT 1 FROM information_schema.columns k
                   WHERE k.table_schema = 'public' AND k.table_name = c.relname
                     AND k.column_name = 'organizationId') AS has_org,
           EXISTS (SELECT 1 FROM information_schema.columns k
                   WHERE k.table_schema = 'public' AND k.table_name = c.relname
                     AND k.column_name = 'id') AS has_id
    FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public' AND c.relkind = 'r' AND c.relname <> ALL (excluded)
  LOOP
    IF NOT t.has_id THEN CONTINUE; END IF;
    args := CASE
      WHEN t.has_org THEN '''org'''
      WHEN t.name = 'organizations' THEN '''self'''
      WHEN t.name = 'role_permissions' THEN '''parent'', ''roleId'', ''roles'''
      WHEN t.name = 'user_roles' THEN '''parent'', ''userId'', ''users'''
      WHEN t.name = 'permissions' THEN '''global'''
      ELSE NULL END;
    IF args IS NULL THEN CONTINUE; END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS "_sync_capture" ON %I', t.name);
    EXECUTE format('CREATE TRIGGER "_sync_capture" AFTER INSERT OR UPDATE OR DELETE ON %I '
                   'FOR EACH ROW EXECUTE FUNCTION "_sync_capture"(%s)', t.name, args);
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;

SELECT "_sync_install_triggers"();
