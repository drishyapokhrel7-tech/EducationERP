import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import type { Prisma, PrismaClient } from "@prisma/client";
import * as crypto from "node:crypto";
import { PrismaService } from "../../prisma/prisma.service";
import { loadCatalog, quoteIdent, visibleToOrg, type SyncTable } from "./sync-catalog";

// Cloud side of desktop sync (docs/DESKTOP.md). A desktop links once with
// an admin's sign-in and then talks to these routes with its device token:
//
//   tables + snapshot   first download of the organization's data
//   pull (changes)      everything changed here since the device's cursor,
//                       except what the device itself sent
//   push (changes)      the device's own changes, applied here
//
// Pull always returns each row's current state, not the change history,
// so a device only ever needs to upsert or delete what it receives.

export interface DeviceContext {
  deviceId: string;
  organizationId: string;
}

export interface PushedChange {
  table: string;
  id: string;
  op: "U" | "D";
  row?: Record<string, unknown> | null;
  /** When the change was made on the device (ISO). Decides conflicts. */
  changedAt: string;
}

export interface PushResult {
  applied: number;
  conflicts: number;
  errors: { table: string; id: string; message: string }[];
}

const MAX_PAGE = 1000;
const hashToken = (secret: string) => crypto.createHash("sha256").update(secret).digest("hex");

@Injectable()
export class SyncService {
  private catalog: Promise<Map<string, SyncTable>> | null = null;
  private schemaVersion: Promise<string> | null = null;

  constructor(private readonly prisma: PrismaService) {}

  private tables(): Promise<Map<string, SyncTable>> {
    this.catalog ??= loadCatalog(this.prisma as unknown as PrismaClient).catch((err) => {
      this.catalog = null;
      throw err;
    });
    return this.catalog;
  }

  /** Name of the newest applied migration. Device and cloud must match. */
  currentSchema(): Promise<string> {
    this.schemaVersion ??= this.prisma
      .$queryRawUnsafe<{ name: string }[]>(
        `SELECT migration_name AS name FROM "_prisma_migrations"
         WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
         ORDER BY migration_name DESC LIMIT 1`,
      )
      .then((rows) => rows[0]?.name ?? "")
      .catch((err) => {
        this.schemaVersion = null;
        throw err;
      });
    return this.schemaVersion;
  }

  async assertSameSchema(deviceSchema: string | undefined): Promise<void> {
    const cloud = await this.currentSchema();
    if (deviceSchema !== cloud) {
      throw new ConflictException(
        "This desktop app and the web system are on different versions. Update the desktop app, then sync again.",
      );
    }
  }

  // ---- Devices -----------------------------------------------------

  async linkDevice(organizationId: string, userId: string, input: { name: string; platform?: string }) {
    const secret = crypto.randomBytes(32).toString("base64url");
    const device = await this.prisma.withTenant(organizationId, (tx) =>
      tx.syncDevice.create({
        data: {
          organizationId,
          name: input.name.slice(0, 120) || "Desktop",
          platform: input.platform?.slice(0, 40),
          tokenHash: hashToken(secret),
          linkedById: userId,
        },
      }),
    );
    return {
      deviceId: device.id,
      organizationId,
      // The organization and device ids travel in the token so it can be
      // checked under that organization's row-level security.
      token: `${organizationId}.${device.id}.${secret}`,
      schema: await this.currentSchema(),
    };
  }

  listDevices(organizationId: string) {
    return this.prisma.withTenant(organizationId, (tx) =>
      tx.syncDevice.findMany({
        where: { organizationId },
        select: { id: true, name: true, platform: true, createdAt: true, lastSeenAt: true, revokedAt: true },
        orderBy: { createdAt: "desc" },
      }),
    );
  }

  async revokeDevice(organizationId: string, id: string) {
    const result = await this.prisma.withTenant(organizationId, (tx) =>
      tx.syncDevice.updateMany({ where: { id, organizationId, revokedAt: null }, data: { revokedAt: new Date() } }),
    );
    if (result.count === 0) throw new NotFoundException("Device not found");
  }

  async authenticate(token: string | undefined): Promise<DeviceContext> {
    const [organizationId, deviceId, secret] = (token ?? "").split(".");
    if (!organizationId || !deviceId || !secret) throw new UnauthorizedException("Missing device token");
    const device = await this.prisma.withTenant(organizationId, (tx) =>
      tx.syncDevice.findFirst({ where: { id: deviceId, organizationId } }),
    );
    const expected = Buffer.from(device?.tokenHash ?? "", "hex");
    const given = Buffer.from(hashToken(secret), "hex");
    if (!device || device.revokedAt || expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
      throw new UnauthorizedException("This desktop is not linked any more. Link it again.");
    }
    // Last-seen is informational; don't let it slow every request.
    if (!device.lastSeenAt || Date.now() - device.lastSeenAt.getTime() > 60_000) {
      void this.prisma
        .withTenant(organizationId, (tx) =>
          tx.syncDevice.update({ where: { id: deviceId }, data: { lastSeenAt: new Date() } }),
        )
        .catch(() => {});
    }
    return { deviceId, organizationId };
  }

  // ---- Snapshot ----------------------------------------------------

  /** The tables to download, and the change cursor to pull from afterwards. */
  async snapshotPlan(device: DeviceContext) {
    const tables = [...(await this.tables()).values()].map((t) => ({ name: t.name, mode: t.mode.kind }));
    // Taken before the download starts: anything changed during it is
    // pulled again afterwards (pull is idempotent).
    const [{ cursor }] = await this.prisma.$queryRawUnsafe<{ cursor: string }[]>(
      `SELECT COALESCE(MAX(seq), 0)::text AS cursor FROM "_sync_changes"`,
    );
    void device;
    return { tables, cursor, schema: await this.currentSchema() };
  }

  async snapshotPage(device: DeviceContext, tableName: string, after: string | undefined, limit: number) {
    const table = (await this.tables()).get(tableName);
    if (!table) throw new NotFoundException(`"${tableName}" does not sync`);
    const take = Math.min(Math.max(limit || MAX_PAGE, 1), MAX_PAGE);
    const rows = await this.prisma.withTenant(device.organizationId, (tx) =>
      tx.$queryRawUnsafe<{ id: string; row: Record<string, unknown> }[]>(
        `SELECT t.id::text AS id, to_jsonb(t) AS row FROM ${quoteIdent(table.name)} t
         WHERE ${visibleToOrg(table, "$1")} AND t.id::text > $2
         ORDER BY t.id::text LIMIT ${take}`,
        device.organizationId,
        after ?? "",
      ),
    );
    return { rows: rows.map((r) => r.row), next: rows.length === take ? rows[rows.length - 1].id : null };
  }

  // ---- Pull --------------------------------------------------------

  async pull(device: DeviceContext, since: string, limit: number) {
    const take = Math.min(Math.max(limit || 500, 1), MAX_PAGE);
    const catalog = await this.tables();
    return this.prisma.withTenant(device.organizationId, async (tx) => {
      const changes = await tx.$queryRawUnsafe<{ seq: string; table: string; id: string; op: string }[]>(
        `SELECT seq::text AS seq, "tableName" AS "table", "rowId" AS id, op FROM "_sync_changes"
         WHERE seq > $1::bigint
           AND ("organizationId" = $2 OR "organizationId" IS NULL)
           AND origin IS DISTINCT FROM $3
         ORDER BY seq LIMIT ${take}`,
        since || "0",
        device.organizationId,
        device.deviceId,
      );
      // Only the latest state of each row matters.
      const latest = new Map<string, { table: string; id: string; op: string; seq: string }>();
      for (const c of changes) latest.set(`${c.table}\u0000${c.id}`, c);
      const byTable = new Map<string, string[]>();
      for (const c of latest.values()) {
        if (c.op === "U" && catalog.has(c.table)) byTable.set(c.table, [...(byTable.get(c.table) ?? []), c.id]);
      }
      const rows = new Map<string, Record<string, unknown>>();
      for (const [name, ids] of byTable) {
        const table = catalog.get(name)!;
        const found = await tx.$queryRawUnsafe<{ id: string; row: Record<string, unknown> }[]>(
          `SELECT t.id::text AS id, to_jsonb(t) AS row FROM ${quoteIdent(name)} t
           WHERE t.id::text = ANY($2::text[]) AND ${visibleToOrg(table, "$1")}`,
          device.organizationId,
          ids,
        );
        for (const r of found) rows.set(`${name}\u0000${r.id}`, r.row);
      }
      const out = [...latest.values()]
        .filter((c) => catalog.has(c.table))
        .map((c) => {
          const row = rows.get(`${c.table}\u0000${c.id}`);
          // Gone (or no longer this organization's) since it changed: delete.
          return row ? { table: c.table, id: c.id, op: "U" as const, row } : { table: c.table, id: c.id, op: "D" as const };
        });
      return {
        changes: out,
        cursor: changes.length ? changes[changes.length - 1].seq : since || "0",
        hasMore: changes.length === take,
      };
    });
  }

  // ---- Push --------------------------------------------------------

  // Applies the device's changes in the order given (the device sends
  // parents before children). Each change runs in its own savepoint so one
  // bad row doesn't block the rest. A row also changed here since the
  // device's last pull (`baseSeq`) is a conflict: deletes win, otherwise
  // the newer change wins, and the other version goes to sync_conflicts.
  async push(device: DeviceContext, baseSeq: string, changes: PushedChange[]): Promise<PushResult> {
    const catalog = await this.tables();
    const result: PushResult = { applied: 0, conflicts: 0, errors: [] };
    await this.prisma.withTenant(device.organizationId, async (tx) => {
      // Tags the trigger's change rows so they are not sent back to this device.
      await tx.$executeRawUnsafe(`SELECT set_config('app.sync_origin', $1, true)`, device.deviceId);
      for (const [i, change] of changes.entries()) {
        const table = catalog.get(change.table);
        if (!table) {
          result.errors.push({ table: change.table, id: change.id, message: "This table does not sync." });
          continue;
        }
        const sp = `sp_${i}`;
        await tx.$executeRawUnsafe(`SAVEPOINT ${sp}`);
        try {
          const outcome = await this.applyOne(tx, device, table, baseSeq, change);
          if (outcome === "conflict") result.conflicts++;
          else if (outcome === "applied") result.applied++;
          await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${sp}`);
        } catch (err) {
          await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${sp}`);
          result.errors.push({
            table: change.table,
            id: change.id,
            message: err instanceof Error ? err.message.split("\n").pop()!.slice(0, 300) : String(err),
          });
        }
      }
    });
    return result;
  }

  private async applyOne(
    tx: PrismaClient,
    device: DeviceContext,
    table: SyncTable,
    baseSeq: string,
    change: PushedChange,
  ): Promise<"applied" | "conflict" | "skipped"> {
    const name = quoteIdent(table.name);
    if (table.mode.kind === "global") throw new ForbiddenException("Shared catalogue rows can only change on the web.");

    // The row as it is here now, if this organization can see it.
    const [current] = await tx.$queryRawUnsafe<{ row: Record<string, unknown> }[]>(
      `SELECT to_jsonb(t) AS row FROM ${name} t WHERE t.id::text = $2 AND ${visibleToOrg(table, "$1")}`,
      device.organizationId,
      change.id,
    );
    const exists = await tx.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM ${name} WHERE id::text = $1`, change.id);
    if (exists.length && !current) throw new ForbiddenException("That record belongs to another organization.");
    if (current && this.isSharedRow(table, current.row)) {
      throw new ForbiddenException("Shared records (system roles) can only change on the web.");
    }
    if (change.op === "U") await this.assertOwnRow(tx, device, table, change);

    const [theirs] = await tx.$queryRawUnsafe<{ op: string; changedAt: Date }[]>(
      `SELECT op, "changedAt" FROM "_sync_changes"
       WHERE "tableName" = $1 AND "rowId" = $2 AND seq > $3::bigint AND origin IS DISTINCT FROM $4
       ORDER BY seq DESC LIMIT 1`,
      table.name,
      change.id,
      baseSeq || "0",
      device.deviceId,
    );

    let conflict = false;
    if (theirs) {
      conflict = true;
      const deviceWins =
        change.op === "D" || (theirs.op !== "D" && new Date(change.changedAt).getTime() > theirs.changedAt.getTime());
      await tx.syncConflict.create({
        data: {
          organizationId: device.organizationId,
          deviceId: device.deviceId,
          tableName: table.name,
          rowId: change.id,
          kept: deviceWins ? "device" : "cloud",
          keptRow: ((deviceWins ? change.row : current?.row) ?? undefined) as Prisma.InputJsonValue | undefined,
          discardedRow: ((deviceWins ? current?.row : change.row) ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      });
      if (!deviceWins) {
        // The cloud's version stays. Queue it again so the device gets it
        // on its next pull even if it skipped the earlier change.
        await tx.$executeRawUnsafe(
          `SELECT "_sync_requeue"($1, $2, $3)`,
          table.name,
          change.id,
          device.organizationId,
        );
        return "conflict";
      }
    }

    if (change.op === "D") {
      await tx.$executeRawUnsafe(`DELETE FROM ${name} WHERE id::text = $1`, change.id);
    } else {
      const cols = table.columns.filter((c) => c !== "id");
      await tx.$executeRawUnsafe(
        `INSERT INTO ${name} SELECT * FROM jsonb_populate_record(NULL::${name}, $1::jsonb)
         ON CONFLICT (id) DO UPDATE SET ${cols.map((c) => `${quoteIdent(c)} = EXCLUDED.${quoteIdent(c)}`).join(", ")}`,
        JSON.stringify(change.row),
      );
    }
    return conflict ? "conflict" : "applied";
  }

  private isSharedRow(table: SyncTable, row: Record<string, unknown>): boolean {
    return table.mode.kind === "org" && row.organizationId == null;
  }

  // A pushed row must belong to the device's own organization.
  private async assertOwnRow(tx: PrismaClient, device: DeviceContext, table: SyncTable, change: PushedChange) {
    const row = change.row;
    if (!row || String(row.id) !== change.id) throw new ForbiddenException("Malformed change.");
    const mode = table.mode;
    let ok = false;
    if (mode.kind === "org") ok = row.organizationId === device.organizationId;
    else if (mode.kind === "self") ok = change.id === device.organizationId;
    else if (mode.kind === "parent") {
      const parent = await tx.$queryRawUnsafe<unknown[]>(
        `SELECT 1 FROM ${quoteIdent(mode.parent)} WHERE id::text = $1 AND "organizationId" = $2`,
        typeof row[mode.column] === "string" ? row[mode.column] : "",
        device.organizationId,
      );
      ok = parent.length > 0;
    }
    if (!ok) throw new ForbiddenException("That record belongs to another organization.");
  }
}
