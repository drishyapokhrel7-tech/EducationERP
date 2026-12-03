# Ovexa Education desktop app

`apps/desktop` is the whole Education ERP running on one school PC, so the school
keeps working when the internet is down. It follows the GarmentERP Desktop layout
(`~/website/GarmentERPDesktop`, see its `DESKTOP.md`): an Electron app with a
built-in server, a database on the PC, a tray icon, and (coming) phones on the
school LAN and syncing with the web system.

```
 School PC: Ovexa Education
   ├─ window (Electron) + tray
   ├─ gateway :8800   /     → web UI   (apps/web, Next standalone build)
   │                  /api  → API      (services/api, unchanged, DESKTOP_MODE=1)
   ├─ Postgres 17 (embedded-postgres) on 127.0.0.1:54329, data in <app data>/pgdata
   ├─ <app data>/files   uploaded files (STORAGE_DRIVER=local)
   └─ <app data>/logs    api.log, web.log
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

## Status

| Phase | What | State |
|---|---|---|
| 1 | Desktop shell: Postgres, API, web UI, gateway, tray, menus | done (macOS tested from source; backups not yet: the bundled Postgres has no `pg_dump`) |
| 2 | Link to the school's cloud account, first download | planned |
| 3 | Two-way sync with conflict list | planned |
| 4 | Phones on the LAN (QR pairing) | planned |
| 5 | Windows and macOS installers, auto-update | planned |

## Known gaps

- **Backups**: the embedded Postgres build ships without `pg_dump`. Daily backups
  arrive with the installers (phase 5), which will bundle it.
- **Electron's binary**: pnpm only runs install scripts for packages listed under
  `allowBuilds` in `pnpm-workspace.yaml`. `electron` is listed now; on an older
  checkout run `node node_modules/electron/install.js` once.
