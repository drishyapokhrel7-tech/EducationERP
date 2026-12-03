import { BrowserWindow } from "electron";

// Small frameless window shown while the database and services start,
// so a cold start (30 s or so on first run) never looks frozen.
const HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;font-family:-apple-system,"Segoe UI",system-ui,sans-serif;color:#fff;
    background:linear-gradient(135deg,#1e2a78 0%,#3b3fa8 55%,#6b3fa8 100%);-webkit-app-region:drag;user-select:none}
  .wrap{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px}
  .logo{width:64px;height:64px;border-radius:18px;background:rgba(255,255,255,.15);display:grid;place-items:center;
    box-shadow:0 8px 30px rgba(0,0,0,.25)}
  h1{margin:0;font-size:20px;font-weight:600;letter-spacing:-.01em}
  .bar{width:240px;height:4px;border-radius:4px;background:rgba(255,255,255,.2);overflow:hidden}
  .bar i{display:block;height:100%;width:40%;border-radius:4px;background:#fff;animation:slide 1.2s ease-in-out infinite}
  @keyframes slide{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}
  #msg{font-size:13px;opacity:.8;min-height:18px;text-align:center;max-width:320px}
  .err .bar{display:none} .err #msg{opacity:1}
</style></head><body><div class="wrap" id="wrap">
  <div class="logo"><svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.8"
    stroke-linecap="round" stroke-linejoin="round"><path d="M21.42 10.92a1 1 0 0 0-.02-1.84l-8.57-3.9a2 2 0 0 0-1.66 0
    l-8.57 3.9a1 1 0 0 0 0 1.83l8.57 3.91a2 2 0 0 0 1.66 0z"/><path d="M22 10v6"/><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/></svg></div>
  <h1>Ovexa Education</h1><div class="bar"><i></i></div><div id="msg">Starting…</div>
</div></body></html>`;

export function createSplash(): BrowserWindow {
  const win = new BrowserWindow({
    width: 420,
    height: 300,
    frame: false,
    resizable: false,
    show: false,
    center: true,
    backgroundColor: "#2b3290",
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  win.once("ready-to-show", () => win.show());
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(HTML)}`);
  return win;
}

export function setSplashMessage(win: BrowserWindow, message: string, error = false): void {
  if (win.isDestroyed()) return;
  const js = `document.getElementById('msg').textContent=${JSON.stringify(message)};` +
    (error ? "document.getElementById('wrap').classList.add('err');" : "");
  void win.webContents.executeJavaScript(js).catch(() => {});
}
