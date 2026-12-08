// End-to-end check of desktop ⇄ web sync, entirely on this machine:
//
//   "cloud"   = a second embedded Postgres + the real API (services/api dist)
//   "desktop" = an embedded Postgres + the real SyncAgent
//
// Both databases get the same migrations and seed as production. The
// "web" side's edits are plain SQL on the cloud database (exactly what the
// change-capture trigger sees when the web app writes).
//
//   pnpm --filter @education-erp/desktop test:sync
//
// Needs `pnpm build:api` first. Leaves nothing behind (temp folder).

import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { postgresBinDir, startPostgres, type RunningPostgres } from "../electron/main/postgres";
import { SyncAgent, type SyncLink } from "../electron/main/sync/agent";
import { CloudClient } from "../electron/main/sync/cloud";

const repo = path.resolve(__dirname, "../../..");
const apiDir = path.join(repo, "services/api");
const migrations = path.join(apiDir, "prisma/migrations");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "edu-sync-"));
const API_PORT = 4411;
const cloudUrl = `http://127.0.0.1:${API_PORT}`;

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (!ok) failures++;
  console.log(`${ok ? "  ✓" : "  ✗"} ${name}${!ok && detail !== undefined ? `  → ${JSON.stringify(detail)}` : ""}`);
}
const step = (s: string) => console.log(`\n${s}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function runToEnd(script: string, env: Record<string, string>) {
  return new Promise<void>((resolve, reject) => {
    const c = spawn(process.execPath, [script], { cwd: apiDir, env: { ...process.env, ...env }, stdio: "ignore" });
    c.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${script} exit ${code}`))));
  });
}

let api: ChildProcess | null = null;
const databases: RunningPostgres[] = [];
let cleanup: (() => Promise<void>) | null = null;
async function startApi(db: RunningPostgres) {
  const log = fs.openSync(path.join(work, "api.log"), "a");
  api = spawn(process.execPath, [path.join(apiDir, "dist/src/main.js")], {
    cwd: apiDir,
    stdio: ["ignore", log, log],
    env: {
      ...process.env,
      NODE_ENV: "production",
      DESKTOP_MODE: "1",
      PORT: String(API_PORT),
      DATABASE_URL: db.ownerUrl,
      RUNTIME_DATABASE_URL: db.runtimeUrl,
      JWT_ACCESS_SECRET: crypto.randomBytes(32).toString("hex"),
      PLATFORM_JWT_SECRET: crypto.randomBytes(32).toString("hex"),
      STORAGE_DRIVER: "local",
      LOCAL_STORAGE_DIR: path.join(work, "files"),
      LOCAL_STORAGE_PUBLIC_BASE_URL: `${cloudUrl}/uploads`,
      REDIS_URL: "",
    },
  });
  for (let i = 0; i < 180; i++) {
    const up = await new Promise<boolean>((r) =>
      http.get(`${cloudUrl}/auth/captcha`, (res) => r((res.resume(), res.statusCode === 200))).on("error", () => r(false)),
    );
    if (up) return;
    if (api.exitCode !== null) break;
    await sleep(500);
  }
  throw new Error(`API didn't start; see ${path.join(work, "api.log")}`);
}
function stopApi() {
  api?.kill();
  api = null;
}

async function sql<T = Record<string, unknown>>(db: RunningPostgres, text: string, params: unknown[] = []) {
  const c = db.client();
  await c.connect();
  try {
    return (await c.query(text, params)).rows as T[];
  } finally {
    await c.end();
  }
}
const subjectName = async (db: RunningPostgres, id: string) =>
  (await sql<{ name: string }>(db, `SELECT name FROM subjects WHERE id = $1`, [id]))[0]?.name ?? null;

async function main() {
  console.log(`Working folder: ${work}`);
  const seed = path.join(apiDir, "dist/prisma/seed.js");
  const pgOpts = (name: string, port: number) => ({
    databaseDir: path.join(work, name),
    port,
    superPassword: "harness",
    runtimePassword: "harness-runtime",
    binDir: postgresBinDir(path.resolve(apiDir, "../..")),
  });

  // HARNESS_CLOUD_URL (owner) + HARNESS_CLOUD_RUNTIME_URL (app_runtime):
  // use a real, already-migrated database (e.g. a Neon test database) as
  // the cloud instead of a local one.
  const external = process.env.HARNESS_CLOUD_URL;
  let cloud: RunningPostgres;
  if (external) {
    step("Using the external cloud database (+ local API)…");
    const runtimeUrl = process.env.HARNESS_CLOUD_RUNTIME_URL ?? external;
    cloud = { ownerUrl: external, runtimeUrl, pgvector: true, client: () => new pg.Client({ connectionString: external }), stop: async () => {} };
    await sql(cloud, `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_runtime;`);
  } else {
    step("Starting the stand-in cloud (Postgres + API)…");
    cloud = await startPostgres(pgOpts("cloud", 54411), migrations, () => {});
    databases.push(cloud);
  }
  await runToEnd(seed, { DATABASE_URL: cloud.ownerUrl });
  await startApi(cloud);

  // A school on the web system, plus a second school that must never reach
  // this desktop.
  const org = crypto.randomUUID();
  const other = crypto.randomUUID();
  const [s1, s2, otherSubject, role] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  await sql(cloud, `INSERT INTO organizations (id, name, slug, "updatedAt") VALUES ($1, 'Harness School', $3, now()), ($2, 'Other School', $4, now())`, [org, other, `harness-${org.slice(0, 8)}`, `other-${other.slice(0, 8)}`]);
  cleanup = async () => {
    // Remove everything this run made on the cloud (cascades from the schools).
    await sql(cloud, `DELETE FROM students WHERE "organizationId" = ANY($1::text[])`, [[org, other]]).catch(() => {});
    await sql(cloud, `DELETE FROM sync_conflicts WHERE "organizationId" = ANY($1::text[])`, [[org, other]]).catch(() => {});
    await sql(cloud, `DELETE FROM organizations WHERE id = ANY($1::text[])`, [[org, other]]);
    await sql(cloud, `DELETE FROM "_sync_changes" WHERE "organizationId" = ANY($1::text[])`, [[org, other]]);
  };
  await sql(cloud, `INSERT INTO subjects (id, "organizationId", name, code, "updatedAt") VALUES ($1, $4, 'Maths', 'MTH', now()), ($2, $4, 'Science', 'SCI', now()), ($3, $5, 'Secret', 'SEC', now())`, [s1, s2, otherSubject, org, other]);
  await sql(cloud, `INSERT INTO roles (id, "organizationId", name, "isSystem", "updatedAt") VALUES ($1, $2, 'Librarian', false, now())`, [role, org]);

  // Register a device the way POST /sync/devices does (that route needs an
  // admin sign-in, which needs a CAPTCHA a person types).
  const deviceId = crypto.randomUUID();
  const secret = crypto.randomBytes(32).toString("base64url");
  await sql(
    cloud,
    `INSERT INTO sync_devices (id, "organizationId", name, platform, "tokenHash") VALUES ($1, $2, 'Harness PC', $3, $4)`,
    [deviceId, org, process.platform, crypto.createHash("sha256").update(secret).digest("hex")],
  );
  const link: SyncLink = { cloudUrl, token: `${org}.${deviceId}.${secret}`, deviceId, organizationId: org };

  step("Starting the desktop database…");
  const desk = await startPostgres(pgOpts("desktop", 54412), migrations, () => {});
  databases.push(desk);
  await runToEnd(seed, { DATABASE_URL: desk.ownerUrl });
  const deskFiles = path.join(work, "desktop-files");
  const agent = new SyncAgent(desk.client, null, () => {}, deskFiles);

  step("1. Linking downloads the school");
  check("desktop starts empty", await agent.isEmpty());
  await agent.downloadAll(link, () => {});
  check("school arrived", (await sql(desk, `SELECT 1 FROM organizations WHERE id = $1`, [org])).length === 1);
  check("its subjects arrived", (await sql(desk, `SELECT 1 FROM subjects WHERE "organizationId" = $1`, [org])).length === 2);
  check("its custom role arrived", (await sql(desk, `SELECT 1 FROM roles WHERE id = $1`, [role])).length === 1);
  check("the other school did not", (await sql(desk, `SELECT 1 FROM organizations WHERE id = $1`, [other])).length === 0);
  check("nor its subjects", (await sql(desk, `SELECT 1 FROM subjects WHERE id = $1`, [otherSubject])).length === 0);
  const sysIds = async (db: RunningPostgres) =>
    (await sql<{ id: string }>(db, `SELECT id FROM roles WHERE "organizationId" IS NULL ORDER BY id`)).map((r) => r.id).join();
  check("system roles have the web system's ids", (await sysIds(desk)) === (await sysIds(cloud)));
  const permCount = async (db: RunningPostgres) => (await sql<{ n: number }>(db, `SELECT count(*)::int n FROM permissions`))[0].n;
  check("permissions match", (await permCount(desk)) === (await permCount(cloud)));

  step("2. Desktop → web");
  const s3 = crypto.randomUUID();
  await sql(desk, `INSERT INTO subjects (id, "organizationId", name, code, "updatedAt") VALUES ($1, $2, 'Nepali', 'NEP', now())`, [s3, org]);
  await sql(desk, `UPDATE subjects SET name = 'Mathematics', "updatedAt" = now() WHERE id = $1`, [s1]);
  await agent.syncNow();
  check("sent, nothing waiting", agent.status.state === "idle" && agent.status.pending === 0, agent.status);
  check("new subject reached the web", (await subjectName(cloud, s3)) === "Nepali");
  check("edit reached the web", (await subjectName(cloud, s1)) === "Mathematics");
  const perm = (await sql<{ id: string }>(desk, `SELECT id FROM permissions LIMIT 1`))[0].id;
  await sql(desk, `INSERT INTO role_permissions (id, "roleId", "permissionId") VALUES ($1, $2, $3)`, [crypto.randomUUID(), role, perm]);
  await agent.syncNow();
  check(
    "permission given to a role reached the web (parent-owned table)",
    (await sql(cloud, `SELECT 1 FROM role_permissions WHERE "roleId" = $1 AND "permissionId" = $2`, [role, perm])).length === 1,
    agent.status,
  );

  step("3. Web → desktop");
  const s4 = crypto.randomUUID();
  await sql(cloud, `UPDATE subjects SET name = 'General Science', "updatedAt" = now() WHERE id = $1`, [s2]);
  await sql(cloud, `INSERT INTO subjects (id, "organizationId", name, code, "updatedAt") VALUES ($1, $2, 'English', 'ENG', now())`, [s4, org]);
  await sql(cloud, `UPDATE subjects SET name = 'Top secret', "updatedAt" = now() WHERE id = $1`, [otherSubject]);
  await agent.syncNow();
  check("web edit reached the desktop", (await subjectName(desk, s2)) === "General Science");
  check("web insert reached the desktop", (await subjectName(desk, s4)) === "English");
  check("other school's edit did not", (await subjectName(desk, otherSubject)) === null);
  check("the desktop's own changes didn't come back as local changes", agent.status.pending === 0, agent.status);

  step("4. Deletes, both ways");
  await sql(desk, `DELETE FROM subjects WHERE id = $1`, [s3]);
  await sql(cloud, `DELETE FROM subjects WHERE id = $1`, [s4]);
  await agent.syncNow();
  check("deleted on desktop → gone on web", (await subjectName(cloud, s3)) === null);
  check("deleted on web → gone on desktop", (await subjectName(desk, s4)) === null);

  step("5. Same row edited on both sides");
  const conflicts = async () => (await sql<{ n: number }>(cloud, `SELECT count(*)::int n FROM sync_conflicts`))[0].n;
  const before = await conflicts();
  await sql(cloud, `UPDATE subjects SET name = 'web (older)', "updatedAt" = now() WHERE id = $1`, [s1]);
  await sleep(20);
  await sql(desk, `UPDATE subjects SET name = 'desktop (newer)', "updatedAt" = now() WHERE id = $1`, [s1]);
  await agent.syncNow();
  check("newer desktop edit wins on the web", (await subjectName(cloud, s1)) === "desktop (newer)");
  check("…and stays on the desktop", (await subjectName(desk, s1)) === "desktop (newer)");
  check("the conflict is recorded", (await conflicts()) === before + 1);

  await sql(desk, `UPDATE subjects SET name = 'desktop (older)', "updatedAt" = now() WHERE id = $1`, [s2]);
  await sleep(20);
  await sql(cloud, `UPDATE subjects SET name = 'web (newer)', "updatedAt" = now() WHERE id = $1`, [s2]);
  await agent.syncNow();
  if ((await subjectName(desk, s2)) !== "web (newer)") await agent.syncNow();
  check("newer web edit wins on the web", (await subjectName(cloud, s2)) === "web (newer)");
  check("…and replaces the desktop's", (await subjectName(desk, s2)) === "web (newer)");
  check("that conflict is recorded too", (await conflicts()) === before + 2);

  await sql(cloud, `UPDATE subjects SET name = 'edited on web', "updatedAt" = now() WHERE id = $1`, [s2]);
  await sleep(20);
  await sql(desk, `DELETE FROM subjects WHERE id = $1`, [s2]);
  await agent.syncNow();
  check("a delete beats an edit", (await subjectName(cloud, s2)) === null && (await subjectName(desk, s2)) === null);

  step("6. Offline, then back online");
  stopApi();
  await sleep(300);
  await sql(desk, `UPDATE subjects SET name = 'edited offline', "updatedAt" = now() WHERE id = $1`, [s1]);
  await agent.syncNow();
  check("reports offline", agent.status.state === "offline", agent.status);
  check("1 change waiting", agent.status.pending === 1, agent.status);
  await startApi(cloud);
  await agent.syncNow();
  check("back online: sent", (await subjectName(cloud, s1)) === "edited offline" && agent.status.state === "idle", agent.status);
  check("nothing waiting", agent.status.pending === 0, agent.status);

  step("7. Uploaded files, both ways");
  const photo = crypto.randomBytes(2048);
  fs.mkdirSync(path.join(deskFiles, org), { recursive: true });
  fs.writeFileSync(path.join(deskFiles, org, "photo-1.png"), photo);
  const st1 = crypto.randomUUID();
  const localPhoto = `/api/uploads/${org}/photo-1.png`;
  await sql(desk, `INSERT INTO students (id, "organizationId", "studentCode", "firstName", "lastName", "dateOfBirth", "photoUrl", "updatedAt")
    VALUES ($1, $2, 'STU-9001', 'Asha', 'Gurung', '2014-04-01', $3, now())`, [st1, org, localPhoto]);
  await agent.syncNow();
  const photoUrl = async (db: RunningPostgres, id: string) =>
    (await sql<{ photoUrl: string | null }>(db, `SELECT "photoUrl" FROM students WHERE id = $1`, [id]))[0]?.photoUrl ?? null;
  const cloudPhoto = await photoUrl(cloud, st1);
  check("desktop photo reached the web as a web file", !!cloudPhoto?.startsWith(`${cloudUrl}/uploads/${org}/`), cloudPhoto);
  const fetched = cloudPhoto ? Buffer.from(await (await fetch(cloudPhoto)).arrayBuffer()) : Buffer.alloc(0);
  check("…with the same bytes", fetched.equals(photo));
  check("the desktop row keeps its own file", (await photoUrl(desk, st1)) === localPhoto);

  const doc = crypto.randomBytes(3000);
  fs.mkdirSync(path.join(work, "files", org), { recursive: true });
  fs.writeFileSync(path.join(work, "files", org, "web-photo.png"), doc);
  const st2 = crypto.randomUUID();
  await sql(cloud, `INSERT INTO students (id, "organizationId", "studentCode", "firstName", "lastName", "dateOfBirth", "photoUrl", "updatedAt")
    VALUES ($1, $2, 'STU-9002', 'Bikash', 'Rai', '2013-09-12', $3, now())`, [st2, org, `${cloudUrl}/uploads/${org}/web-photo.png`]);
  await sql(cloud, `UPDATE students SET "firstName" = 'Asha K.', "updatedAt" = now() WHERE id = $1`, [st1]);
  await agent.syncNow();
  const deskPhoto = await photoUrl(desk, st2);
  check("web photo arrives as a file on the PC", !!deskPhoto?.startsWith(`/api/uploads/${org}/synced-`), deskPhoto);
  const onDisk = deskPhoto ? path.join(deskFiles, deskPhoto.replace("/api/uploads/", "")) : "";
  check("…with the same bytes", !!onDisk && fs.existsSync(onDisk) && fs.readFileSync(onDisk).equals(doc));
  check("a web edit to a row with a desktop photo keeps the PC's file", (await photoUrl(desk, st1)) === localPhoto, await photoUrl(desk, st1));

  step("8. The web system refuses what isn't this school's");
  const client = new CloudClient(cloudUrl, link.token, await agent.schemaVersion());
  const forged = await client.push("0", [
    {
      table: "subjects",
      id: otherSubject,
      op: "U",
      changedAt: new Date().toISOString(),
      row: { id: otherSubject, organizationId: other, name: "hacked", code: "SEC", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
    },
    { table: "permissions", id: perm, op: "D", changedAt: new Date().toISOString() },
  ]);
  check("another school's row is refused", forged.errors.some((e) => e.id === otherSubject), forged);
  check("shared catalogue rows are refused", forged.errors.some((e) => e.id === perm), forged);
  check("other school untouched", (await subjectName(cloud, otherSubject)) === "Top secret");
  const stale = new CloudClient(cloudUrl, link.token, "00000000000000_old");
  const staleErr = await stale.pull("0").then(() => null, (e: Error) => e.message);
  check("an out-of-date desktop is told to update", !!staleErr, staleErr);
  const bad = new CloudClient(cloudUrl, `${org}.${deviceId}.wrong`, await agent.schemaVersion());
  check("a wrong token is refused", (await bad.pull("0").then(() => false, () => true)));

  console.log(`\n${failures ? `${failures} check(s) failed` : "All checks passed"}.`);
}

main()
  .catch((err) => {
    failures++;
    console.error(err);
  })
  .finally(async () => {
    stopApi();
    if (cleanup) await cleanup().then(() => console.log("Removed the test schools from the cloud."), (e: Error) => console.log(`Cleanup failed: ${e.message}`));
    for (const db of databases) await db.stop().catch(() => {});
    if (!failures) fs.rmSync(work, { recursive: true, force: true });
    else console.log(`Left ${work} for inspection (api.log).`);
    process.exit(failures ? 1 : 0);
  });
