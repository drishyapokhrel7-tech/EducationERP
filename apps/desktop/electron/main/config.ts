import { app } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SyncLink } from "./sync/agent";

// Per-install settings, created on first start and kept in the app's
// data folder. The secrets never leave this PC: database passwords for
// the built-in Postgres and the API's token-signing keys.
export interface DesktopConfig {
  /** Port of the built-in gateway (window and LAN devices). */
  port: number;
  pgPort: number;
  pgSuperPassword: string;
  pgRuntimePassword: string;
  jwtAccessSecret: string;
  platformJwtSecret: string;
  /** Set once this PC is linked to the school's web system. */
  sync?: SyncLink;
  /** Pre-filled web system address on the link page. */
  defaultCloudUrl?: string;
  window?: { width: number; height: number; x?: number; y?: number; maximized: boolean };
}

const secret = () => crypto.randomBytes(32).toString("hex");

export function dataDir(...parts: string[]): string {
  return path.join(app.getPath("userData"), ...parts);
}

const configFile = () => dataDir("config.json");

export function loadConfig(): DesktopConfig {
  const defaults: DesktopConfig = {
    port: 8800,
    pgPort: 54329,
    pgSuperPassword: secret(),
    pgRuntimePassword: secret(),
    jwtAccessSecret: secret(),
    platformJwtSecret: secret(),
  };
  let stored: Partial<DesktopConfig> = {};
  try {
    stored = JSON.parse(fs.readFileSync(configFile(), "utf8"));
  } catch {
    // First start, or an unreadable file: start from fresh defaults.
  }
  const config = { ...defaults, ...stored };
  saveConfig(config);
  return config;
}

export function saveConfig(config: DesktopConfig): void {
  fs.mkdirSync(path.dirname(configFile()), { recursive: true });
  fs.writeFileSync(configFile(), JSON.stringify(config, null, 2), { mode: 0o600 });
}
