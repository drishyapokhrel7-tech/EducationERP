import pg from "pg";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

// The ERP's own Postgres, inside the app's data folder. Same engine as the
// cloud database (Neon), so the API runs unchanged: row-level security,
// transactions and every query behave exactly as they do online.

const DB_NAME = "education_erp";
const SUPERUSER = "postgres";
// Same role the cloud API connects as: no BYPASSRLS, so the tenant
// policies in the migrations are enforced here too.
const RUNTIME_ROLE = "app_runtime";

export interface RunningPostgres {
  ownerUrl: string;
  runtimeUrl: string;
  pgvector: boolean;
  stop: () => Promise<void>;
  client: () => pg.Client;
}

export type Progress = (message: string) => void;

// No Electron imports in this file: the sync test harness
// (scripts/sync-harness.ts) starts a stand-in cloud database with it too.
export interface PostgresOptions {
  databaseDir: string;
  port: number;
  superPassword: string;
  runtimePassword: string;
  /** Folder holding initdb, pg_ctl and postgres (see postgresBinDir). */
  binDir: string;
}

/**
 * Where the Postgres programs are. Installed apps ship them in
 * resources/postgres; from source they come from the @embedded-postgres
 * package for this platform (a dependency of apps/desktop).
 */
export function postgresBinDir(repoRoot: string, resourcesPath?: string): string {
  if (resourcesPath) return path.join(resourcesPath, "postgres", "bin");
  const platform = process.platform === "win32" ? "windows" : process.platform;
  return path.join(repoRoot, "node_modules", "@embedded-postgres", `${platform}-${process.arch}`, "native", "bin");
}

function run(binDir: string, program: string, args: string[]): Promise<{ code: number; output: string }> {
  const exe = path.join(binDir, process.platform === "win32" ? `${program}.exe` : program);
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      env: { ...process.env, LC_MESSAGES: "C", LANG: "C" },
      windowsHide: true,
    });
    let output = "";
    child.stdout.on("data", (d: Buffer) => (output += d.toString()));
    child.stderr.on("data", (d: Buffer) => (output += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });
}

export async function startPostgres(
  config: PostgresOptions,
  migrationsDir: string,
  progress: Progress,
): Promise<RunningPostgres> {
  const databaseDir = config.databaseDir;
  const firstStart = !fs.existsSync(path.join(databaseDir, "PG_VERSION"));
  const { binDir } = config;
  const logFile = path.join(path.dirname(databaseDir), "logs", "postgres.log");
  fs.mkdirSync(path.dirname(logFile), { recursive: true });

  if (firstStart) {
    progress("Creating the database (first start only)…");
    fs.mkdirSync(databaseDir, { recursive: true });
    const pwFile = path.join(os.tmpdir(), `edu-pg-${crypto.randomBytes(6).toString("hex")}`);
    fs.writeFileSync(pwFile, `${config.superPassword}\n`, { mode: 0o600 });
    try {
      // UTF-8 everywhere (Nepali text), and the C locale, which works with
      // it on every system (a Windows locale would pick a legacy encoding).
      const init = await run(binDir, "initdb", [
        `--pgdata=${databaseDir}`,
        "--auth=scram-sha-256",
        `--username=${SUPERUSER}`,
        `--pwfile=${pwFile}`,
        "--encoding=UTF8",
        "--locale=C",
      ]);
      if (init.code !== 0) throw new Error(`Creating the database failed: ${init.output.trim()}`);
    } finally {
      fs.rmSync(pwFile, { force: true });
    }
  }

  progress("Starting the database…");
  // A server left running by a crash: stop it so it restarts with this
  // start's settings.
  if ((await run(binDir, "pg_ctl", ["status", "-D", databaseDir])).code === 0) {
    await run(binDir, "pg_ctl", ["stop", "-D", databaseDir, "-m", "fast", "-w"]);
  }
  // pg_ctl, not postgres directly: on Windows it drops administrator
  // rights, which Postgres refuses to run with. Only this PC can reach
  // the database; LAN devices go through the API.
  const started = await run(binDir, "pg_ctl", [
    "start",
    "-D",
    databaseDir,
    "-l",
    logFile,
    "-w",
    "-t",
    "120",
    "-o",
    `-p ${config.port} -c listen_addresses=127.0.0.1`,
  ]);
  if (started.code !== 0) {
    throw new Error(`The database didn't start: ${started.output.trim()} (see ${logFile})`);
  }
  const stop = async () => {
    await run(binDir, "pg_ctl", ["stop", "-D", databaseDir, "-m", "fast", "-w"]);
  };

  const client = (database = DB_NAME) =>
    new pg.Client({
      host: "127.0.0.1",
      port: config.port,
      user: SUPERUSER,
      password: config.superPassword,
      database,
    });

  const admin = client("postgres");
  await admin.connect();
  try {
    const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [DB_NAME]);
    if (exists.rowCount === 0) await admin.query(`CREATE DATABASE ${DB_NAME}`);
    const role = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [RUNTIME_ROLE]);
    const pw = config.runtimePassword.replace(/'/g, "''");
    await admin.query(
      role.rowCount === 0
        ? `CREATE ROLE ${RUNTIME_ROLE} LOGIN NOBYPASSRLS PASSWORD '${pw}'`
        : `ALTER ROLE ${RUNTIME_ROLE} LOGIN NOBYPASSRLS PASSWORD '${pw}'`,
    );
  } finally {
    await admin.end();
  }

  const db = client();
  await db.connect();
  let pgvector = false;
  try {
    const available = await db.query("SELECT 1 FROM pg_available_extensions WHERE name = 'vector'");
    pgvector = (available.rowCount ?? 0) > 0;
    await migrate(db, migrationsDir, pgvector, progress);
    // Sync change capture on every synced table, including tables added by
    // migrations written before they called this themselves.
    const hasInstaller = await db.query(`SELECT 1 FROM pg_proc WHERE proname = '_sync_install_triggers'`);
    if (hasInstaller.rowCount) await db.query(`SELECT "_sync_install_triggers"()`);
    // The cloud database got these grants by hand; here they are applied
    // after every migration run so new tables are reachable by the API.
    await db.query(`
      GRANT USAGE ON SCHEMA public TO ${RUNTIME_ROLE};
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${RUNTIME_ROLE};
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${RUNTIME_ROLE};
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${RUNTIME_ROLE};
    `);
  } finally {
    await db.end();
  }

  const url = (user: string, password: string) =>
    `postgresql://${user}:${encodeURIComponent(password)}@127.0.0.1:${config.port}/${DB_NAME}`;
  return {
    ownerUrl: url(SUPERUSER, config.superPassword),
    runtimeUrl: url(RUNTIME_ROLE, config.runtimePassword),
    pgvector,
    stop,
    client: () => client(),
  };
}

// Applies the API's Prisma migrations in order and records each in
// `_prisma_migrations` exactly as `prisma migrate deploy` does (same
// table, same sha256 checksum), so either tool can take over later and
// the app does not have to ship the Prisma CLI.
async function migrate(db: pg.Client, migrationsDir: string, pgvector: boolean, progress: Progress) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
      "id" VARCHAR(36) PRIMARY KEY NOT NULL,
      "checksum" VARCHAR(64) NOT NULL,
      "finished_at" TIMESTAMPTZ,
      "migration_name" VARCHAR(255) NOT NULL,
      "logs" TEXT,
      "rolled_back_at" TIMESTAMPTZ,
      "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
      "applied_steps_count" INTEGER NOT NULL DEFAULT 0
    )`);
  const applied = new Set(
    (
      await db.query<{ migration_name: string }>(
        `SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
      )
    ).rows.map((r) => r.migration_name),
  );
  const names = fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(migrationsDir, d.name, "migration.sql")))
    .map((d) => d.name)
    .sort();
  const pending = names.filter((n) => !applied.has(n));
  for (const [i, name] of pending.entries()) {
    progress(`Preparing the database (${i + 1} of ${pending.length})…`);
    const original = fs.readFileSync(path.join(migrationsDir, name, "migration.sql"), "utf8");
    const checksum = crypto.createHash("sha256").update(original).digest("hex");
    const sql = pgvector ? original : withoutPgvector(original);
    await db.query("BEGIN");
    try {
      await db.query(sql);
      await db.query(
        `INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, applied_steps_count)
         VALUES ($1, $2, now(), $3, 1)`,
        [crypto.randomUUID(), checksum, name],
      );
      await db.query("COMMIT");
    } catch (err) {
      await db.query("ROLLBACK");
      throw new Error(`Database update "${name}" failed: ${(err as Error).message}`);
    }
  }
}

// Without pgvector, face embeddings are stored as plain float arrays.
// Everything else works; only face matching (cameras, library face
// check) needs the internet until pgvector ships for this platform.
function withoutPgvector(sql: string): string {
  return sql
    .replace(/CREATE EXTENSION IF NOT EXISTS vector;?/gi, "SELECT 1;")
    .replace(/\bvector\(\d+\)/gi, "real[]");
}
