# Ovexa Education desktop app

`apps/desktop` is the whole Education ERP running on one school PC, so the school
keeps working when the internet is down. It follows the GarmentERP Desktop layout
(`~/website/GarmentERPDesktop`, see its `DESKTOP.md`): an Electron app with a
built-in server, a database on the PC, a tray icon, two-way sync with the web
system, and (coming) phones on the school LAN.

```
 School PC: Ovexa Education
   ├─ window (Electron) + tray
   ├─ gateway :8800   /     → web UI   (apps/web, Next standalone build)
   │                  /api  → API      (services/api, unchanged, DESKTOP_MODE=1)
   ├─ Postgres 17 (binaries from @embedded-postgres, run with pg_ctl) on 127.0.0.1:54329, data in <app data>/pgdata
   ├─ <app data>/files   uploaded files (STORAGE_DRIVER=local)
   ├─ <app data>/logs    api.log, web.log
   └─ sync agent  ⇄  web system API  /sync/*   (every 15 s, and 2 s after a write)
```

Unlike GarmentERP, which stores everything in SQLite, this app runs a real
Postgres. The API relies on Postgres row-level security for tenant isolation and
on pgvector for face matching, so the desktop runs the exact same API and
migrations as the cloud instead of a second implementation.

`<app data>` is `~/Library/Application Support/Ovexa Education` on macOS and
`%APPDATA%\Ovexa Education` on Windows. `config.json` there holds this install's
own database passwords and token-signing keys, generated on first start. They
never leave the PC.

## Running from source

```bash
pnpm --filter @education-erp/desktop build:api
```

```bash
pnpm --filter @education-erp/desktop build:web
```

```bash
pnpm --filter @education-erp/desktop dev
```

The first start creates the database and applies every migration (about half a
minute), behind a splash screen. Later starts take a few seconds.

## How the database is set up

- `electron/main/postgres.ts` starts Postgres and creates the `education_erp`
  database and the `app_runtime` role (no BYPASSRLS, the same role the cloud API
  uses, so tenant policies are enforced).
- It applies `services/api/prisma/migrations` itself and records each one in
  `_prisma_migrations` with Prisma's own checksum, so `prisma migrate deploy` sees
  the same history. The app therefore does not ship the Prisma CLI.
- The bundled Postgres build has no pgvector. Until pgvector ships with the
  installers, face embeddings are stored as `real[]` on the desktop, and face
  matching (camera recognition, library face check) needs the cloud.

## Demo school

*File → Demo school…* (or "try it with a demo school" on the link page) adds
Everest Academy & College, a fictional school from
`services/api/prisma/seed-demo.ts`, with sample programs, classes and students
and one login per role. The password for all is `DemoPass123!`:

| Role | Sign in as |
|---|---|
| Organization Admin | `admin@everest-academy.demo` |
| Principal | `principal@everest-academy.demo` |
| Teacher | `teacher@everest-academy.demo` |
| Accountant | `accountant@everest-academy.demo` |
| Librarian | `librarian@everest-academy.demo` |
| Receptionist | `reception@everest-academy.demo` |
| Exam Coordinator | `exams@everest-academy.demo` |
| Parent/Guardian | `parent@everest-academy.demo` |
| Student | `everest-academy-college.STU-0001` |

It is a separate organization beside any school already on the PC, and it can't
be added to a PC linked to a web system. The seed is idempotent; the web
system's `pnpm --filter @education-erp/api demo:seed` creates the same logins.

## Syncing with the web system

A desktop is linked to one school (organization) on the web system. Linking
needs an **empty** desktop: it downloads the school and replaces the desktop's
seeded system roles and permissions with the web system's, so ids match.

**Linking.** On first start with no school on the PC, the window opens
`/desktop/link`. Later, *File → Sync with web system…* or the sync pill in the top
bar. A school admin enters the web system's API address, signs in (with the web
system's CAPTCHA, typed by the person), and names the PC. The cloud returns a
device token (`orgId.deviceId.secret`; only its sha256 is stored, in
`sync_devices`), kept in `config.json` as `sync`. The desktop then downloads every
synced table page by page. The `/desktop/*` routes answer on the PC itself only
(loopback), never to the LAN. Set `EDU_CLOUD_URL` to pre-fill the address.

**Change capture.** Migration `20261204090000_sync_change_capture` adds, on both
sides:

- `_sync_changes(seq, tableName, rowId, op, organizationId, origin, changedAt)`,
  filled by the `_sync_capture` trigger on every synced table. `origin` is
  `app.sync_origin` (NULL = a normal write; on the cloud, the device id when a
  device pushed it).
- `_sync_install_triggers()`, which puts the trigger on every table except a
  short exclusion list (sessions, CAPTCHAs, verification codes, platform-wide
  tables, face embeddings). Its arguments say how a row belongs to a school:
  own `organizationId`, the organization itself, via a parent row
  (`role_permissions` → `roles`, `user_roles` → `users`), or the shared
  `permissions` catalogue (read-only for devices).
- **Any later migration that adds a table must end with
  `SELECT "_sync_install_triggers"();`** or the new table won't sync.

**The loop** (`apps/desktop/electron/main/sync/agent.ts`): push, then pull.

- Push: local changes since the push cursor, one per row with its current state,
  in batches under 80 KB. The cloud (`services/api/src/modules/sync`) checks each
  row belongs to the device's school and applies it in its own savepoint.
- Conflicts are decided on the cloud: a delete wins; otherwise the newer change
  wins (by each side's clock). Both versions go to `sync_conflicts`. When the
  cloud keeps its own version it re-queues it, so the desktop gets it on the
  same pull.
- Pull: changes since the pull cursor that the device didn't make itself, as
  each row's current state, applied with `session_replication_role = replica`
  (no triggers, no foreign-key ordering) in the same transaction that moves
  the cursor. Rows edited locally and not yet pushed are skipped this round.
- Rows the cloud refuses are listed on the Sync page (`_desktop_sync_failures`).
- **Uploaded files** cross with their rows (`sync/files.ts`). A desktop
  stores uploads as `/api/uploads/<org>/<file>`; the web system uses its
  storage's URLs (Google Drive in production). Pushing, each desktop file in a
  row is uploaded once (`POST /sync/files`) and the row goes up with the web
  URL. Pulling, each web file URL (prefixes from `GET /sync/files/config`) is
  downloaded once into `<app data>/files` and the row is stored with the
  desktop URL, so files open offline. `_desktop_files` remembers each pair. A
  file that can't be fetched keeps its web URL and is tried again next time.
- The device sends its newest migration name; a desktop on another schema
  version is told to update instead of syncing.

**Testing.** `pnpm --filter @education-erp/desktop test:sync` (after
`build:api`) runs a stand-in cloud (second embedded Postgres + the real API) and
a desktop database, and checks linking, both directions, deletes, both conflict
outcomes, offline and reconnect, uploaded files both ways, school isolation, and
token/schema refusals.
To use a real (already migrated) database as the cloud instead, set
`HARNESS_CLOUD_URL` (owner) and `HARNESS_CLOUD_RUNTIME_URL` (`app_runtime`); the
test schools it creates there are deleted at the end.

## Installers and releases

Installers are built from a Mac, for Windows (NSIS `.exe`, x64) and macOS
(`.dmg`, Apple silicon, unsigned: the first time, right-click the app and
choose Open):

```bash
cd apps/desktop
pnpm build:api && pnpm build:web   # the API and the desktop web build
pnpm dist:win                      # release/Ovexa-Education-Setup-<version>.exe
pnpm dist:mac                      # release/Ovexa-Education-<version>-mac-arm64.dmg
```

`scripts/stage.mjs win|mac` gathers what the installed app runs into `stage/`:
the API with its production `node_modules` and the Prisma engine for that
system, the Next standalone server, and the Postgres programs (for Windows,
from the `@embedded-postgres/windows-x64` package). `scripts/after-pack.cjs`
copies them into the app's `resources/` (electron-builder leaves
`node_modules` out of `extraResources`).

Releases go to the public, installers-only repository
`DRISHYAM-OVEXA/EducationERP-releases` (the source repository stays private),
the same arrangement as Garment ERP. The website's Ovexa School page
(`ovexa-technology-site`, `lib/solutions.js` → `releaseRepo`) links to the
latest release's `.exe`. To publish, bump `version` in `apps/desktop/package.json`, then:

```bash
GH_TOKEN=<token with write access to the releases repo> pnpm release:win
```

## Status

| Phase | What | State |
|---|---|---|
| 1 | Desktop shell: Postgres, API, web UI, gateway, tray, menus | done (macOS tested from source; backups not yet: the bundled Postgres has no `pg_dump`) |
| 2 | Link to the school's cloud account, first download | built; passes the sync test against a local stand-in cloud and a Neon database |
| 3 | Two-way sync with conflict list | built; same. Conflict list is recorded on the cloud, not yet shown in a UI |
| 4 | Phones on the LAN (QR pairing) | planned |
| 5 | Windows and macOS installers, auto-update | installers built (macOS installer tested; Windows built from this Mac, not yet run on a Windows PC); auto-update not wired |

## Known gaps

- **Duplicate numbers**: two sides issuing the same receipt or student number
  offline is refused by the unique index and listed as a failed row; automatic
  renumbering is not built.
- **Clocks**: "newer wins" trusts each side's clock.
- **`_sync_changes` grows** without pruning for now.
- **Face matching** stays cloud-only (no pgvector on the desktop), and
  `face_embeddings` don't sync.

- **Backups**: the bundled Postgres build ships without `pg_dump`, so daily
  backups are not built yet.
- **Electron's binary**: pnpm only runs install scripts for packages listed under
  `allowBuilds` in `pnpm-workspace.yaml`. `electron` is listed now; on an older
  checkout run `node node_modules/electron/install.js` once.
