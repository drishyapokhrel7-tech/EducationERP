import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { dataDir, type DesktopConfig } from "./config";
import type { RunningPostgres } from "./postgres";

// Where the API, web UI and migrations live. From source that is the
// monorepo itself; installed apps have them under resources/.
export interface AppPaths {
  apiMain: string;
  /** The API's seed: system roles and the permission catalogue. */
  apiSeed: string;
  apiDemoSeed: string;
  webServer: string;
  migrations: string;
}

export function sourcePaths(repoRoot: string): AppPaths {
  return {
    apiMain: path.join(repoRoot, "services/api/dist/src/main.js"),
    apiSeed: path.join(repoRoot, "services/api/dist/prisma/seed.js"),
    apiDemoSeed: path.join(repoRoot, "services/api/dist/prisma/seed-demo.js"),
    webServer: path.join(repoRoot, "apps/web/.next-desktop/standalone/apps/web/server.js"),
    migrations: path.join(repoRoot, "services/api/prisma/migrations"),
  };
}

/** Installed app: what scripts/stage.mjs put under resources/. */
export function packagedPaths(resourcesPath: string): AppPaths {
  const api = path.join(resourcesPath, "api");
  return {
    apiMain: path.join(api, "dist/src/main.js"),
    apiSeed: path.join(api, "dist/prisma/seed.js"),
    apiDemoSeed: path.join(api, "dist/prisma/seed-demo.js"),
    webServer: path.join(resourcesPath, "web/apps/web/server.js"),
    migrations: path.join(api, "prisma/migrations"),
  };
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

function waitForHttp(port: number, pathName: string, timeoutMs: number, child: ChildProcess): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      if (child.exitCode !== null) return reject(new Error(`exited with code ${child.exitCode}`));
      const req = http.get({ host: "127.0.0.1", port, path: pathName, timeout: 2000 }, (res) => {
        res.resume();
        resolve();
      });
      req.on("error", retry);
      req.on("timeout", () => {
        req.destroy();
        retry();
      });
    };
    const retry = () => {
      if (Date.now() - started > timeoutMs) reject(new Error("did not start in time"));
      else setTimeout(tryOnce, 300);
    };
    tryOnce();
  });
}

// Runs a Node script with Electron's own Node runtime, so the app needs
// no separate Node install. Output goes to logs/<name>.log.
function runNode(name: string, script: string, env: Record<string, string>, cwd: string): ChildProcess {
  fs.mkdirSync(dataDir("logs"), { recursive: true });
  const log = fs.createWriteStream(dataDir("logs", `${name}.log`), { flags: "a" });
  log.write(`\n--- ${new Date().toISOString()} starting ${name}\n`);
  const child = spawn(process.execPath, [script], {
    cwd,
    env: { ...process.env, ...env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  return child;
}

// Runs a one-off script (the seed) and waits for it to finish.
export function runNodeToEnd(name: string, script: string, env: Record<string, string>): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = runNode(name, script, env, path.dirname(script));
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`${name} failed (exit ${code}). See logs/${name}.log.`)),
    );
  });
}

export interface RunningServices {
  apiPort: number;
  webPort: number;
  stop: () => void;
}

export async function startServices(
  config: DesktopConfig,
  db: RunningPostgres,
  paths: AppPaths,
): Promise<RunningServices> {
  const [apiPort, webPort] = await Promise.all([freePort(), freePort()]);
  const uploads = dataDir("files");
  fs.mkdirSync(uploads, { recursive: true });

  const api = runNode(
    "api",
    paths.apiMain,
    {
      NODE_ENV: "production",
      DESKTOP_MODE: "1",
      PORT: String(apiPort),
      DATABASE_URL: db.ownerUrl,
      RUNTIME_DATABASE_URL: db.runtimeUrl,
      JWT_ACCESS_SECRET: config.jwtAccessSecret,
      PLATFORM_JWT_SECRET: config.platformJwtSecret,
      // Same origin as the UI (the gateway), so CORS never applies; this
      // only matters if something calls the API port directly.
      CORS_ORIGIN: `http://localhost:${config.port}`,
      STORAGE_DRIVER: "local",
      LOCAL_STORAGE_DIR: uploads,
      LOCAL_STORAGE_PUBLIC_BASE_URL: "/api/uploads",
      // No Redis on a desktop: the API then leaves its health queue out.
      REDIS_URL: "",
    },
    path.dirname(paths.apiMain),
  );
  const web = runNode(
    "web",
    paths.webServer,
    { NODE_ENV: "production", PORT: String(webPort), HOSTNAME: "127.0.0.1" },
    path.dirname(paths.webServer),
  );
  const stop = () => {
    api.kill();
    web.kill();
  };
  try {
    await Promise.all([
      waitForHttp(apiPort, "/auth/captcha", 90_000, api).catch((e) => {
        throw new Error(`The ERP service ${e.message}. See logs/api.log.`);
      }),
      waitForHttp(webPort, "/login", 90_000, web).catch((e) => {
        throw new Error(`The ERP screens ${e.message}. See logs/web.log.`);
      }),
    ]);
  } catch (err) {
    stop();
    throw err;
  }
  return { apiPort, webPort, stop };
}

// One address for everything: /api/* goes to the API (prefix removed),
// the rest to the web UI. The window and, later, LAN devices use it.
export function startGateway(
  port: number,
  host: string,
  services: RunningServices,
  hooks: {
    /** Serves a request itself (the /desktop/ pages); true when handled. */
    intercept?: (req: http.IncomingMessage, res: http.ServerResponse) => boolean;
    /** Called after the API answers a write (POST/PUT/PATCH/DELETE). */
    onApiWrite?: () => void;
  } = {},
): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    if (hooks.intercept?.(req, res)) return;
    const url = req.url ?? "/";
    const toApi = url === "/api" || url.startsWith("/api/");
    const upstream = http.request(
      {
        host: "127.0.0.1",
        port: toApi ? services.apiPort : services.webPort,
        path: toApi ? url.slice(4) || "/" : url,
        method: req.method,
        headers: {
          ...req.headers,
          host: `127.0.0.1:${toApi ? services.apiPort : services.webPort}`,
          // Per-device rate limits and sign-in logs need the real caller.
          "x-forwarded-for": req.socket.remoteAddress ?? "",
        },
      },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
        if (toApi && req.method !== "GET" && req.method !== "HEAD" && (up.statusCode ?? 500) < 400) {
          up.once("end", () => hooks.onApiWrite?.());
        }
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end("The ERP service is restarting. Try again in a moment.");
    });
    req.pipe(upstream);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}
