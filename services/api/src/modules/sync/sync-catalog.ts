import type { PrismaClient } from "@prisma/client";

// Which tables sync, and how each one belongs to an organization. Read
// from the database itself: a table syncs exactly when it carries the
// _sync_capture trigger (installed by _sync_install_triggers(), see
// migration 20261204090000_sync_change_capture), and the trigger's
// arguments say how its organization is found. No hand-kept list to
// drift out of date when a migration adds a table.

export type OrgMode =
  | { kind: "org" } // own "organizationId" column (NULL = shared, e.g. system roles)
  | { kind: "self" } // the organizations table: id is the organization
  | { kind: "parent"; column: string; parent: string } // via a parent row's "organizationId"
  | { kind: "global" }; // shared catalogue (permissions): read-only for devices

export interface SyncTable {
  name: string;
  mode: OrgMode;
  columns: string[];
}

export const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

export async function loadCatalog(db: PrismaClient): Promise<Map<string, SyncTable>> {
  const triggers = await db.$queryRawUnsafe<{ table: string; args: string[] }[]>(`
    SELECT c.relname AS "table",
           string_to_array(rtrim(encode(t.tgargs, 'escape'), E'\\\\000'), E'\\\\000') AS args
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND t.tgname = '_sync_capture' AND NOT t.tgisinternal`);
  const columns = await db.$queryRawUnsafe<{ table: string; column: string }[]>(`
    SELECT table_name AS "table", column_name AS "column"
    FROM information_schema.columns
    WHERE table_schema = 'public'
    ORDER BY table_name, ordinal_position`);
  const byTable = new Map<string, string[]>();
  for (const { table, column } of columns) {
    byTable.set(table, [...(byTable.get(table) ?? []), column]);
  }
  const catalog = new Map<string, SyncTable>();
  for (const { table, args } of triggers) {
    const [kind, column, parent] = args;
    const mode: OrgMode =
      kind === "org"
        ? { kind: "org" }
        : kind === "self"
          ? { kind: "self" }
          : kind === "parent"
            ? { kind: "parent", column, parent }
            : { kind: "global" };
    catalog.set(table, { name: table, mode, columns: byTable.get(table) ?? [] });
  }
  return catalog;
}

// SQL condition (on alias `t`) for "this row is visible to a device of
// organization $1": its own rows plus shared catalogue rows. Used for
// every read, because several synced tables (users, roles,
// organizations, ...) have no row-level security of their own.
export function visibleToOrg(table: SyncTable, orgParam: string): string {
  switch (table.mode.kind) {
    case "org":
      return `(t."organizationId" = ${orgParam} OR t."organizationId" IS NULL)`;
    case "self":
      return `t.id = ${orgParam}`;
    case "parent":
      return `EXISTS (SELECT 1 FROM ${quoteIdent(table.mode.parent)} p
                      WHERE p.id = t.${quoteIdent(table.mode.column)}
                        AND (p."organizationId" = ${orgParam} OR p."organizationId" IS NULL))`;
    case "global":
      return "TRUE";
  }
}
