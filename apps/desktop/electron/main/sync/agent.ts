import pg from "pg";
import { CloudClient, CloudError, type CloudChange, type PushChange } from "./cloud";
import { FileMapper } from "./files";

// Keeps this PC's database and the web system's database in step, the
// same loop shape as GarmentERP Desktop's hubAgent: every few seconds,
// push what changed here, then pull what changed there.
//
// - Local changes come from the _sync_changes table the capture trigger
//   fills (origin NULL = made on this PC).
// - Pulled rows are applied with session_replication_role = replica, so
//   they fire no triggers (they are not captured as local changes and
//   foreign keys don't care about order), in the same transaction that
//   moves the pull cursor.
// - Conflicts are decided on the cloud (services/api sync.service.ts):
//   the device pushes first, then pulls the outcome.
//
// No Electron imports: scripts/sync-harness.ts drives it directly.

export interface SyncLink {
  cloudUrl: string;
  token: string;
  deviceId: string;
  organizationId: string;
}

export type SyncState = "unlinked" | "idle" | "syncing" | "offline" | "error";

export interface SyncStatus {
  state: SyncState;
  cloudUrl: string | null;
  lastSyncAt: string | null;
  pending: number;
  lastError: string | null;
  failed: { table: string; id: string; message: string; at: string }[];
}

interface LocalTable {
  name: string;
  mode: string;
  columns: string[];
}

const PUSH_BATCH_BYTES = 80_000; // the API's JSON body limit is 100 KB
const PUSH_READ = 500;
const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

export class SyncAgent {
  private catalog: Map<string, LocalTable> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private status_: SyncStatus;

  constructor(
    private readonly connect: () => pg.Client,
    private link: SyncLink | null,
    private readonly onChange: (status: SyncStatus) => void = () => {},
    /** <app data>/files: where the API keeps uploads on this PC. */
    private readonly filesDir: string | null = null,
  ) {
    this.status_ = {
      state: link ? "idle" : "unlinked",
      cloudUrl: link?.cloudUrl ?? null,
      lastSyncAt: null,
      pending: 0,
      lastError: null,
      failed: [],
    };
  }

  get status(): SyncStatus {
    return this.status_;
  }

  get linked(): boolean {
    return this.link !== null;
  }

  private setStatus(patch: Partial<SyncStatus>) {
    this.status_ = { ...this.status_, ...patch };
    this.onChange(this.status_);
  }

  // ---- Local database helpers ----------------------------------------

  private async withDb<T>(fn: (db: pg.Client) => Promise<T>): Promise<T> {
    const db = this.connect();
    await db.connect();
    try {
      return await fn(db);
    } finally {
      await db.end();
    }
  }

  private async ensureLocalTables(db: pg.Client) {
    await db.query(`
      CREATE TABLE IF NOT EXISTS "_desktop_sync_state" (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS "_desktop_sync_failures" (
        "tableName" TEXT NOT NULL, "rowId" TEXT NOT NULL, message TEXT NOT NULL,
        at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY ("tableName", "rowId"));`);
    await FileMapper.ensureTable(db);
  }

  private files(cloud: CloudClient, link: SyncLink): FileMapper | null {
    return this.filesDir ? new FileMapper(this.filesDir, cloud, link.organizationId) : null;
  }

  private async getState(db: pg.Client, key: string): Promise<string | null> {
    const r = await db.query<{ value: string }>(`SELECT value FROM "_desktop_sync_state" WHERE key = $1`, [key]);
    return r.rows[0]?.value ?? null;
  }

  private setState(db: pg.Client, key: string, value: string) {
    return db.query(
      `INSERT INTO "_desktop_sync_state" (key, value) VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [key, value],
    );
  }

  private async schema(db: pg.Client): Promise<string> {
    const r = await db.query<{ name: string }>(
      `SELECT migration_name AS name FROM "_prisma_migrations"
       WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name DESC LIMIT 1`,
    );
    return r.rows[0]?.name ?? "";
  }

  // Same rule as the cloud (sync-catalog.ts): a table syncs when it has
  // the _sync_capture trigger.
  private async tables(db: pg.Client): Promise<Map<string, LocalTable>> {
    if (this.catalog) return this.catalog;
    const r = await db.query<{ table: string; args: string[] }>(`
      SELECT c.relname AS "table",
             string_to_array(rtrim(encode(t.tgargs, 'escape'), E'\\\\000'), E'\\\\000') AS args
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND t.tgname = '_sync_capture' AND NOT t.tgisinternal`);
    const cols = await db.query<{ table: string; column: string }>(`
      SELECT table_name AS "table", column_name AS "column" FROM information_schema.columns
      WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`);
    const byTable = new Map<string, string[]>();
    for (const c of cols.rows) byTable.set(c.table, [...(byTable.get(c.table) ?? []), c.column]);
    this.catalog = new Map(
      r.rows.map((t) => [t.table, { name: t.table, mode: t.args[0], columns: byTable.get(t.table) ?? [] }]),
    );
    return this.catalog;
  }

  // Upserts rows (or deletes ids) into a table, bypassing triggers and
  // foreign-key checks. Caller holds a transaction with replica mode on.
  private async applyRows(db: pg.Client, table: LocalTable, rows: Record<string, unknown>[]) {
    if (!rows.length) return;
    const cols = table.columns.filter((c) => c !== "id");
    await db.query(
      `INSERT INTO ${quote(table.name)}
       SELECT * FROM jsonb_populate_recordset(NULL::${quote(table.name)}, $1::jsonb)
       ON CONFLICT (id) DO UPDATE SET ${cols.map((c) => `${quote(c)} = EXCLUDED.${quote(c)}`).join(", ")}`,
      [JSON.stringify(rows)],
    );
  }

  // ---- Linking and the first download --------------------------------

  /** True when this PC holds no school data of its own yet. */
  async isEmpty(): Promise<boolean> {
    return this.withDb(async (db) => {
      const r = await db.query(`SELECT count(*)::int AS n FROM organizations`);
      return r.rows[0].n === 0;
    });
  }

  async schemaVersion(): Promise<string> {
    return this.withDb((db) => this.schema(db));
  }

  // Replaces this PC's (empty) database with the organization's data from
  // the cloud. The seeded system roles and permissions are replaced too, so
  // their ids match the cloud's.
  async downloadAll(link: SyncLink, progress: (message: string) => void): Promise<void> {
    await this.withDb(async (db) => {
      await this.ensureLocalTables(db);
      const cloud = new CloudClient(link.cloudUrl, link.token, await this.schema(db));
      const files = this.files(cloud, link);
      const plan = await cloud.snapshotPlan();
      const tables = await this.tables(db);
      await db.query("BEGIN");
      try {
        await db.query("SET LOCAL session_replication_role = replica");
        for (const t of tables.values()) await db.query(`DELETE FROM ${quote(t.name)}`);
        let done = 0;
        for (const { name } of plan.tables) {
          done++;
          const table = tables.get(name);
          if (!table) continue;
          progress(`Downloading your school's data (${done} of ${plan.tables.length})…`);
          let after: string | null = null;
          do {
            const page = await cloud.snapshotPage(name, after);
            const rows: Record<string, unknown>[] = [];
            // One at a time: a page can reference many files.
            for (const r of page.rows) rows.push(files ? await files.toLocal(db, r) : r);
            await this.applyRows(db, table, rows);
            after = page.next;
          } while (after);
        }
        const [{ max }] = (await db.query(`SELECT COALESCE(MAX(seq), 0)::text AS max FROM "_sync_changes"`)).rows;
        await this.setState(db, "pulledSeq", plan.cursor);
        // Nothing made on this PC before linking is sent up.
        await this.setState(db, "pushedSeq", max);
        await this.setState(db, "linkedAt", new Date().toISOString());
        await db.query("COMMIT");
      } catch (err) {
        await db.query("ROLLBACK");
        throw err;
      }
    });
    this.link = link;
    this.setStatus({ state: "idle", cloudUrl: link.cloudUrl, lastSyncAt: new Date().toISOString(), lastError: null });
  }

  // ---- The loop -------------------------------------------------------

  start(intervalMs = 15_000): void {
    this.stop();
    const tick = () => {
      void this.syncNow().finally(() => {
        if (this.timer !== null) this.timer = setTimeout(tick, intervalMs);
      });
    };
    this.timer = setTimeout(tick, 1000);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** One push + pull round. Concurrent calls share the running round. */
  syncNow(): Promise<void> {
    if (!this.link) return Promise.resolve();
    this.running ??= this.round().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async round(): Promise<void> {
    const link = this.link!;
    this.setStatus({ state: "syncing" });
    try {
      await this.withDb(async (db) => {
        await this.ensureLocalTables(db);
        const cloud = new CloudClient(link.cloudUrl, link.token, await this.schema(db));
        const files = this.files(cloud, link);
        await this.push(db, cloud, files);
        await this.pull(db, cloud, files);
        this.setStatus({
          state: "idle",
          lastSyncAt: new Date().toISOString(),
          lastError: null,
          pending: await this.pendingCount(db),
          failed: await this.failures(db),
        });
      });
    } catch (err) {
      const offline = err instanceof CloudError && err.offline;
      const pending = await this.withDb((db) => this.pendingCount(db)).catch(() => this.status_.pending);
      this.setStatus({ state: offline ? "offline" : "error", lastError: (err as Error).message, pending });
    }
  }

  private async pendingCount(db: pg.Client): Promise<number> {
    const pushed = (await this.getState(db, "pushedSeq")) ?? "0";
    const r = await db.query(
      `SELECT count(DISTINCT ("tableName", "rowId"))::int AS n FROM "_sync_changes"
       WHERE seq > $1::bigint AND origin IS NULL`,
      [pushed],
    );
    return r.rows[0].n;
  }

  private async failures(db: pg.Client) {
    const r = await db.query<{ table: string; id: string; message: string; at: Date }>(
      `SELECT "tableName" AS table, "rowId" AS id, message, at FROM "_desktop_sync_failures" ORDER BY at DESC LIMIT 50`,
    );
    return r.rows.map((f) => ({ ...f, at: f.at.toISOString() }));
  }

  private async push(db: pg.Client, cloud: CloudClient, files: FileMapper | null) {
    const tables = await this.tables(db);
    for (;;) {
      const pushed = (await this.getState(db, "pushedSeq")) ?? "0";
      const read = await db.query<{ seq: string; table: string; id: string; op: "U" | "D"; changedAt: Date }>(
        `SELECT seq::text AS seq, "tableName" AS table, "rowId" AS id, op, "changedAt"
         FROM "_sync_changes" WHERE seq > $1::bigint AND origin IS NULL ORDER BY seq LIMIT ${PUSH_READ}`,
        [pushed],
      );
      if (!read.rows.length) return;
      const lastSeq = read.rows[read.rows.length - 1].seq;

      // One change per row, in the order rows first changed (parents before
      // children), carrying the row's latest state.
      const order: string[] = [];
      const latest = new Map<string, (typeof read.rows)[number]>();
      for (const c of read.rows) {
        const key = `${c.table}\u0000${c.id}`;
        if (!latest.has(key)) order.push(key);
        latest.set(key, c);
      }
      const changes: PushChange[] = [];
      for (const key of order) {
        const c = latest.get(key)!;
        const table = tables.get(c.table);
        if (!table || table.mode === "global") continue;
        let row = (
          await db.query<{ row: Record<string, unknown> }>(
            `SELECT to_jsonb(t) AS row FROM ${quote(c.table)} t WHERE t.id::text = $1`,
            [c.id],
          )
        ).rows[0]?.row;
        // System roles (organizationId NULL) belong to the web system.
        if (row && table.mode === "org" && row.organizationId == null) continue;
        // Files this PC holds go up first; the row carries their web URLs.
        if (row && files) row = await files.toCloud(db, row);
        changes.push(
          row
            ? { table: c.table, id: c.id, op: "U", row, changedAt: c.changedAt.toISOString() }
            : { table: c.table, id: c.id, op: "D", changedAt: c.changedAt.toISOString() },
        );
      }

      const baseSeq = (await this.getState(db, "pulledSeq")) ?? "0";
      for (const batch of batches(changes)) {
        const result = await cloud.push(baseSeq, batch);
        for (const e of result.errors) {
          await db.query(
            `INSERT INTO "_desktop_sync_failures" ("tableName", "rowId", message) VALUES ($1, $2, $3)
             ON CONFLICT ("tableName", "rowId") DO UPDATE SET message = EXCLUDED.message, at = now()`,
            [e.table, e.id, e.message],
          );
        }
        // Sent fine this time: clear an older failure for the same row.
        const ok = batch.filter((c) => !result.errors.some((e) => e.table === c.table && e.id === c.id));
        for (const c of ok) {
          await db.query(`DELETE FROM "_desktop_sync_failures" WHERE "tableName" = $1 AND "rowId" = $2`, [c.table, c.id]);
        }
      }
      await this.setState(db, "pushedSeq", lastSeq);
      if (read.rows.length < PUSH_READ) return;
    }
  }

  private async pull(db: pg.Client, cloud: CloudClient, files: FileMapper | null) {
    const tables = await this.tables(db);
    for (;;) {
      const since = (await this.getState(db, "pulledSeq")) ?? "0";
      const page = await cloud.pull(since);
      await db.query("BEGIN");
      try {
        await db.query("SET LOCAL session_replication_role = replica");
        // A row edited here since the last push keeps its local version:
        // it goes up on the next push, the cloud decides, and if the cloud
        // keeps its own version it sends that again.
        const pushed = (await this.getState(db, "pushedSeq")) ?? "0";
        const dirty = new Set(
          (
            await db.query<{ k: string }>(
              `SELECT DISTINCT "tableName" || chr(1) || "rowId" AS k FROM "_sync_changes"
               WHERE seq > $1::bigint AND origin IS NULL`,
              [pushed],
            )
          ).rows.map((r) => r.k),
        );
        const upserts = new Map<string, Record<string, unknown>[]>();
        for (const c of page.changes as CloudChange[]) {
          const table = tables.get(c.table);
          if (!table || dirty.has(`${c.table}\u0001${c.id}`)) continue;
          if (c.op === "D") {
            await db.query(`DELETE FROM ${quote(c.table)} WHERE id::text = $1`, [c.id]);
          } else if (c.row) {
            const row = files ? await files.toLocal(db, c.row) : c.row;
            upserts.set(c.table, [...(upserts.get(c.table) ?? []), row]);
          }
        }
        for (const [name, rows] of upserts) await this.applyRows(db, tables.get(name)!, rows);
        await this.setState(db, "pulledSeq", page.cursor);
        await db.query("COMMIT");
      } catch (err) {
        await db.query("ROLLBACK");
        throw err;
      }
      if (!page.hasMore) return;
    }
  }
}

function* batches(changes: PushChange[]): Generator<PushChange[]> {
  let batch: PushChange[] = [];
  let size = 0;
  for (const c of changes) {
    const bytes = Buffer.byteLength(JSON.stringify(c));
    if (batch.length && size + bytes > PUSH_BATCH_BYTES) {
      yield batch;
      batch = [];
      size = 0;
    }
    batch.push(c);
    size += bytes;
  }
  if (batch.length) yield batch;
}
