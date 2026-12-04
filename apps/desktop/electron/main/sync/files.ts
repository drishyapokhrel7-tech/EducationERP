import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type pg from "pg";
import { CloudError, type CloudClient } from "./cloud";

// Uploaded files inside synced rows. A row only holds a file's URL, and
// the two sides store files differently:
//
//   desktop: "/api/uploads/<org>/<name>"  (a file in <app data>/files)
//   web:     its storage's URL (Google Drive in production, or S3/local)
//
// So rows are translated as they cross. Pushing, every desktop file URL
// in a row is uploaded once and replaced by the web URL; pulling, every
// web file URL is downloaded once into <app data>/files and replaced by
// the desktop URL, so pictures and documents open offline too. Each
// pair is remembered in _desktop_files so a file crosses only once.

const LOCAL_URL = /(?:https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?)?\/api\/uploads\/([A-Za-z0-9._\-/]+)/g;
const MAX_BYTES = 20 * 1024 * 1024; // the API's upload limit

const MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".txt": "text/plain",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};
const EXT = Object.fromEntries(Object.entries(MIME).map(([ext, mime]) => [mime, ext]));

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every string inside a row (columns, and strings nested in JSON columns). */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => strings(v, out));
  return out;
}

function replaceStrings(value: unknown, swap: (s: string) => string): unknown {
  if (typeof value === "string") return swap(value);
  if (Array.isArray(value)) return value.map((v) => replaceStrings(v, swap));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replaceStrings(v, swap)]));
  }
  return value;
}

export class FileMapper {
  private cloudPattern: RegExp | null = null;

  constructor(
    private readonly filesDir: string,
    private readonly cloud: CloudClient,
    private readonly organizationId: string,
  ) {}

  static async ensureTable(db: pg.Client) {
    await db.query(`CREATE TABLE IF NOT EXISTS "_desktop_files" (
      "localUrl" TEXT PRIMARY KEY, "cloudUrl" TEXT NOT NULL UNIQUE)`);
  }

  private async pattern(): Promise<RegExp | null> {
    if (this.cloudPattern === null) {
      const { prefixes } = await this.cloud.fileConfig();
      // A URL runs until whitespace, a quote, or a closing bracket.
      this.cloudPattern = prefixes.length
        ? new RegExp(`(?:${prefixes.map(escape).join("|")})[^\\s"'<>)\\]]*`, "g")
        : /(?!)/g;
    }
    return this.cloudPattern;
  }

  // ---- Desktop → web ------------------------------------------------

  async toCloud(db: pg.Client, row: Record<string, unknown>): Promise<Record<string, unknown>> {
    const found = new Map<string, string>(); // full match → key
    for (const s of strings(row)) for (const m of s.matchAll(LOCAL_URL)) found.set(m[0], m[1]);
    if (!found.size) return row;
    const swap = new Map<string, string>();
    for (const [match, key] of found) {
      const cloudUrl = await this.uploaded(db, key);
      if (cloudUrl) swap.set(match, cloudUrl);
    }
    return replaceStrings(row, (s) => s.replace(LOCAL_URL, (m) => swap.get(m) ?? m)) as Record<string, unknown>;
  }

  private async uploaded(db: pg.Client, key: string): Promise<string | null> {
    const localUrl = `/api/uploads/${key}`;
    const known = await db.query<{ cloudUrl: string }>(`SELECT "cloudUrl" FROM "_desktop_files" WHERE "localUrl" = $1`, [
      localUrl,
    ]);
    if (known.rows[0]) return known.rows[0].cloudUrl;
    const file = path.join(this.filesDir, key);
    if (!file.startsWith(this.filesDir + path.sep) || !fs.existsSync(file)) return null; // gone: send the row as it is
    const mime = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
    try {
      const { url } = await this.cloud.uploadFile(fs.readFileSync(file), path.basename(file), mime);
      await db.query(`INSERT INTO "_desktop_files" ("localUrl", "cloudUrl") VALUES ($1, $2) ON CONFLICT DO NOTHING`, [
        localUrl,
        url,
      ]);
      return url;
    } catch (err) {
      // Offline: stop the round, try again later. Refused (type, size):
      // the row goes up with its desktop URL rather than not at all.
      if (err instanceof CloudError && err.offline) throw err;
      return null;
    }
  }

  // ---- Web → desktop ------------------------------------------------

  async toLocal(db: pg.Client, row: Record<string, unknown>): Promise<Record<string, unknown>> {
    const pattern = await this.pattern();
    if (!pattern) return row;
    const found = new Set<string>();
    for (const s of strings(row)) for (const m of s.matchAll(pattern)) found.add(m[0]);
    if (!found.size) return row;
    const swap = new Map<string, string>();
    for (const url of found) {
      const localUrl = await this.downloaded(db, url);
      if (localUrl) swap.set(url, localUrl);
    }
    return replaceStrings(row, (s) => s.replace(pattern, (m) => swap.get(m) ?? m)) as Record<string, unknown>;
  }

  private async downloaded(db: pg.Client, cloudUrl: string): Promise<string | null> {
    const known = await db.query<{ localUrl: string }>(`SELECT "localUrl" FROM "_desktop_files" WHERE "cloudUrl" = $1`, [
      cloudUrl,
    ]);
    if (known.rows[0]) return known.rows[0].localUrl;
    try {
      const res = await fetch(cloudUrl, { redirect: "follow", signal: AbortSignal.timeout(60_000) });
      if (!res.ok) return null;
      const bytes = Buffer.from(await res.arrayBuffer());
      if (!bytes.length || bytes.length > MAX_BYTES) return null;
      const mime = (res.headers.get("content-type") ?? "").split(";")[0].trim();
      // Drive answers a missing or private file with an HTML page.
      if (mime === "text/html") return null;
      const ext = EXT[mime] ?? (path.extname(new URL(cloudUrl).pathname) || "");
      // <org>/<name>: the only shape the API's file route serves
      // (storage/local-files.controller.ts).
      const name = `synced-${crypto.createHash("sha256").update(cloudUrl).digest("hex").slice(0, 32)}${ext}`;
      const key = `${this.organizationId}/${name}`;
      const file = path.join(this.filesDir, key);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes);
      const localUrl = `/api/uploads/${key}`;
      await db.query(`INSERT INTO "_desktop_files" ("localUrl", "cloudUrl") VALUES ($1, $2) ON CONFLICT DO NOTHING`, [
        localUrl,
        cloudUrl,
      ]);
      return localUrl;
    } catch {
      // Can't fetch it now: keep the web URL (it still works online) and
      // try again the next time this row comes down.
      return null;
    }
  }
}
