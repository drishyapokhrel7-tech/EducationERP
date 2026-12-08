import { app, BrowserWindow, dialog, Menu, nativeImage, shell, Tray } from "electron";
import type http from "node:http";
import path from "node:path";
import { dataDir, loadConfig, saveConfig, type DesktopConfig } from "./config";
import { postgresBinDir, startPostgres, type RunningPostgres } from "./postgres";
import { runNodeToEnd, packagedPaths, sourcePaths, startGateway, startServices, type RunningServices } from "./services";
import { createSplash, setSplashMessage } from "./splash";
import { handleDesktopRoute } from "./desktop-routes";
import { SyncAgent } from "./sync/agent";

// Ovexa Education desktop: the whole ERP on this PC. The built-in
// Postgres, API and web UI start here; the window shows the UI through
// the local gateway. Closing the window keeps everything running in the
// tray (phones on the LAN stay connected, phase 4); Quit stops it all.

const APP_NAME = "Ovexa Education";
app.setName(APP_NAME);

let config: DesktopConfig;
let db: RunningPostgres | null = null;
let services: RunningServices | null = null;
let gateway: http.Server | null = null;
let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let syncAgent: SyncAgent | null = null;
let syncSoon: NodeJS.Timeout | null = null;
// First start with no school on this PC: offer linking before the ERP.
let startPath = "/dashboard";
let quitting = false;
let trayHintShown = false;

const localUrl = () => `http://localhost:${config.port}`;
// From source: apps/desktop → repo root two levels up.
const repoRoot = path.resolve(app.getAppPath(), "../..");
const iconPath = path.join(app.getAppPath(), "resources", "icon.png");

function openExternalSafely(url: string): void {
  if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
}

function showMainWindow(): void {
  if (!gateway) return;
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  const saved = config.window;
  mainWindow = new BrowserWindow({
    width: saved?.width ?? 1440,
    height: saved?.height ?? 900,
    x: saved?.x,
    y: saved?.y,
    minWidth: 900,
    minHeight: 600,
    title: APP_NAME,
    icon: iconPath,
    show: false,
    backgroundColor: "#f7f8fb",
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, "../preload/index.js") },
  });
  if (saved?.maximized ?? true) mainWindow.maximize();
  mainWindow.once("ready-to-show", () => mainWindow?.show());

  const local = localUrl();
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(local)) return { action: "allow" };
    openExternalSafely(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(local)) {
      event.preventDefault();
      openExternalSafely(url);
    }
  });

  const rememberBounds = () => {
    if (!mainWindow) return;
    const b = mainWindow.getNormalBounds();
    config.window = { width: b.width, height: b.height, x: b.x, y: b.y, maximized: mainWindow.isMaximized() };
    saveConfig(config);
  };
  mainWindow.on("close", (event) => {
    rememberBounds();
    if (quitting) return;
    event.preventDefault();
    mainWindow?.hide();
    if (!trayHintShown && tray && process.platform === "win32") {
      trayHintShown = true;
      tray.displayBalloon({
        iconType: "info",
        title: `${APP_NAME} is still running`,
        content: "It keeps running in the tray. Use the tray icon to open or quit it.",
      });
    }
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  void mainWindow.loadURL(`${local}${startPath}`);
}

async function loadDemo(script: string): Promise<void> {
  if (!db) return;
  await runNodeToEnd("demo-seed", script, { DATABASE_URL: db.ownerUrl });
}

async function demoLoaded(): Promise<boolean> {
  if (!db) return false;
  const c = db.client();
  await c.connect();
  try {
    const r = await c.query(`SELECT 1 FROM organizations WHERE slug = 'everest-academy-college'`);
    return r.rowCount === 1;
  } finally {
    await c.end();
  }
}

function openDemoPage(): void {
  showMainWindow();
  void mainWindow?.loadURL(`${localUrl()}/desktop/demo`);
}

function openSyncPage(): void {
  showMainWindow();
  void mainWindow?.loadURL(`${localUrl()}/desktop/sync`);
}

const SYNC_LABEL: Record<string, string> = {
  unlinked: "Not linked to a web system",
  idle: "Synced with the web system",
  syncing: "Syncing…",
  offline: "Offline: changes wait on this PC",
  error: "Sync problem: open Sync to see it",
};

function updateSyncTray(status: { state: string; pending: number }): void {
  const waiting = status.pending ? ` (${status.pending} waiting)` : "";
  tray?.setToolTip(`${APP_NAME}: ${SYNC_LABEL[status.state] ?? status.state}${waiting}`);
}

function quit(): void {
  quitting = true;
  app.quit();
}

function buildMenus(): void {
  const isMac = process.platform === "darwin";
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac ? [{ role: "appMenu" as const }] : []),
      {
        label: "File",
        submenu: [
          { label: "Sync with web system…", click: openSyncPage },
          { label: "Demo school…", click: openDemoPage },
          { label: "Open in web browser", click: () => void shell.openExternal(localUrl()) },
          { label: "Open data folder", click: () => void shell.openPath(dataDir()) },
          { label: "Open logs folder", click: () => void shell.openPath(dataDir("logs")) },
          { type: "separator" },
          { label: isMac ? `Quit ${APP_NAME}` : "Exit", accelerator: "CmdOrCtrl+Q", click: quit },
        ],
      },
      { role: "editMenu" },
      {
        label: "View",
        submenu: [
          { label: "Home", accelerator: "CmdOrCtrl+H", click: () => mainWindow?.loadURL(`${localUrl()}/dashboard`) },
          { role: "reload" },
          { type: "separator" },
          { role: "resetZoom" },
          { role: "zoomIn" },
          { role: "zoomOut" },
          { type: "separator" },
          { role: "togglefullscreen" },
          ...(app.isPackaged ? [] : [{ role: "toggleDevTools" as const }]),
        ],
      },
      { role: "windowMenu" },
    ]),
  );

  // macOS wants a monochrome "template" image it can tint for light/dark
  // menu bars; Windows shows the full-colour icon.
  const trayImage =
    process.platform === "darwin"
      ? nativeImage.createFromPath(path.join(app.getAppPath(), "resources", "trayTemplate.png"))
      : nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  if (process.platform === "darwin") trayImage.setTemplateImage(true);
  tray = new Tray(trayImage);
  tray.setToolTip(APP_NAME);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Open ${APP_NAME}`, click: showMainWindow },
      { label: "Sync with web system…", click: openSyncPage },
      { type: "separator" },
      { label: "Quit", click: quit },
    ]),
  );
  tray.on("click", showMainWindow);
}

async function boot(): Promise<void> {
  if (process.platform === "darwin") app.dock?.setIcon(nativeImage.createFromPath(iconPath));
  const splash = createSplash();
  const progress = (message: string) => setSplashMessage(splash, message);
  try {
    config = loadConfig();
    const paths = app.isPackaged ? packagedPaths(process.resourcesPath) : sourcePaths(repoRoot);
    db = await startPostgres(
      {
        databaseDir: dataDir("pgdata"),
        port: config.pgPort,
        superPassword: config.pgSuperPassword,
        runtimePassword: config.pgRuntimePassword,
        binDir: postgresBinDir(repoRoot, app.isPackaged ? process.resourcesPath : undefined),
      },
      paths.migrations,
      progress,
    );
    // System roles and permissions. Idempotent, so it runs on every start
    // and picks up roles/permissions added by an update.
    progress("Checking roles and permissions…");
    await runNodeToEnd("seed", paths.apiSeed, { DATABASE_URL: db.ownerUrl });
    progress("Starting the ERP…");
    services = await startServices(config, db, paths);
    const agent = new SyncAgent(db.client, config.sync ?? null, updateSyncTray, dataDir("files"));
    syncAgent = agent;
    if (config.sync) agent.start();
    else if (await agent.isEmpty()) startPath = "/desktop/link";
    // This PC only for now; phones on the LAN arrive with pairing.
    gateway = await startGateway(config.port, "127.0.0.1", services, {
      intercept: (req, res) =>
        handleDesktopRoute(
          {
            agent,
            defaultCloudUrl: process.env.EDU_CLOUD_URL ?? config.defaultCloudUrl ?? "",
            loadDemo: () => loadDemo(paths.apiDemoSeed),
            demoLoaded,
            saveLink: (link) => {
              config.sync = link;
              saveConfig(config);
              agent.start();
            },
          },
          req,
          res,
        ),
      // Send a change made here up within a couple of seconds, not at the
      // next 15-second tick.
      onApiWrite: () => {
        if (!agent.linked) return;
        if (syncSoon) clearTimeout(syncSoon);
        syncSoon = setTimeout(() => void agent.syncNow(), 2000);
      },
    });
    buildMenus();
    showMainWindow();
    mainWindow?.once("ready-to-show", () => splash.destroy());
  } catch (err) {
    const message = (err as Error).message;
    console.error("[desktop] start failed:", err);
    setSplashMessage(splash, "Couldn't start.", true);
    await dialog.showMessageBox({
      type: "error",
      title: `${APP_NAME} couldn't start`,
      message: "Ovexa Education couldn't start.",
      detail: `${message}\n\nThe logs folder has the details: ${dataDir("logs")}`,
      buttons: ["Quit"],
    });
    quit();
  }
}

// One copy at a time: a second launch just brings the window forward.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showMainWindow);
  app.on("activate", showMainWindow);
  app.on("window-all-closed", () => {
    // Keep running in the tray.
  });
  app.on("before-quit", () => {
    quitting = true;
  });
  app.on("will-quit", (event) => {
    if (!db) return;
    // Stop the services, then shut the database down cleanly before exiting.
    event.preventDefault();
    syncAgent?.stop();
    gateway?.close();
    services?.stop();
    const pg = db;
    db = null;
    void pg
      .stop()
      .catch(() => {})
      .finally(() => app.exit(0));
  });
  void app.whenReady().then(boot);
}
