import type http from "node:http";
import os from "node:os";
import { cloudCaptcha, cloudLinkDevice, cloudLogin, CloudError, normalizeCloudUrl } from "./sync/cloud";
import type { SyncAgent, SyncLink } from "./sync/agent";

// Pages and endpoints the desktop app itself serves under /desktop/ (the
// rest of the gateway is the ERP). Only this PC may use them: they link
// the PC to the web system and show its sync status.

export interface DesktopRouteContext {
  agent: SyncAgent;
  defaultCloudUrl: string;
  saveLink: (link: SyncLink) => void;
  /** Fills this PC's empty database with the demo school. */
  loadDemo: () => Promise<void>;
  demoLoaded: () => Promise<boolean>;
}

let linkJob: { message: string; error: string | null; done: boolean } | null = null;

const isLoopback = (addr: string | undefined) =>
  addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";

function send(res: http.ServerResponse, status: number, body: unknown, type = "application/json") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(type === "application/json" ? JSON.stringify(body) : String(body));
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, string>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 64_000) throw new Error("Too large");
    chunks.push(chunk as Buffer);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

/** Handles /desktop/* requests. Returns false for anything else. */
export function handleDesktopRoute(ctx: DesktopRouteContext, req: http.IncomingMessage, res: http.ServerResponse): boolean {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (!url.pathname.startsWith("/desktop/")) return false;
  if (!isLoopback(req.socket.remoteAddress)) {
    send(res, 403, { message: "Only available on the school PC itself." });
    return true;
  }
  void route(ctx, url.pathname, req, res).catch((err: Error) => {
    if (!res.headersSent) send(res, err instanceof CloudError && err.status ? err.status : 500, { message: err.message });
  });
  return true;
}

async function route(ctx: DesktopRouteContext, path: string, req: http.IncomingMessage, res: http.ServerResponse) {
  const { agent } = ctx;
  if (req.method === "GET" && path === "/desktop/status") {
    return send(res, 200, { linked: agent.linked, ...agent.status, linkJob });
  }
  if (req.method === "GET" && path === "/desktop/demo-logins") {
    if (!(await ctx.demoLoaded())) return send(res, 404, { message: "No demo school on this PC." });
    return send(res, 200, { password: DEMO_PASSWORD, logins: DEMO_LOGINS.map(([role, login]) => ({ role, login })) });
  }
  if (req.method === "GET" && path === "/desktop/demo") {
    return send(res, 200, demoPage(await ctx.demoLoaded(), agent.linked), "text/html; charset=utf-8");
  }
  if (req.method === "GET" && (path === "/desktop/link" || path === "/desktop/sync")) {
    return send(res, 200, page(ctx.defaultCloudUrl), "text/html; charset=utf-8");
  }
  if (req.method === "POST" && path === "/desktop/api/captcha") {
    const { cloudUrl } = await readJson(req);
    return send(res, 200, await cloudCaptcha(normalizeCloudUrl(cloudUrl ?? "")));
  }
  if (req.method === "POST" && path === "/desktop/api/sync-now") {
    await agent.syncNow();
    return send(res, 200, agent.status);
  }
  if (req.method === "POST" && path === "/desktop/api/demo") {
    // A separate organization: it sits beside any school already on this
    // PC. Not on a linked PC, whose data goes up to the school's web system.
    if (agent.linked) {
      return send(res, 409, { message: "This PC is linked to your school's web system, so the demo school can't be added here." });
    }
    await ctx.loadDemo();
    return send(res, 200, { loaded: true });
  }
  if (req.method === "POST" && path === "/desktop/api/link") {
    if (agent.linked) return send(res, 409, { message: "This PC is already linked." });
    if (linkJob && !linkJob.done) return send(res, 409, { message: "Linking is already under way." });
    if (!(await agent.isEmpty())) {
      return send(res, 409, {
        message:
          "This PC already has school data entered on it. Linking downloads your school from the web system, so it only works on a PC with no data yet.",
      });
    }
    const body = await readJson(req);
    const cloudUrl = normalizeCloudUrl(body.cloudUrl ?? "");
    // Sign in and register the device before answering, so a wrong
    // password or CAPTCHA shows on the form straight away.
    const login = await cloudLogin(cloudUrl, {
      identifier: body.identifier ?? "",
      password: body.password ?? "",
      captchaId: body.captchaId ?? "",
      captchaAnswer: body.captchaAnswer ?? "",
    });
    const device = await cloudLinkDevice(cloudUrl, login.accessToken, {
      name: (body.deviceName || os.hostname()).slice(0, 120),
      platform: process.platform,
    });
    const local = await agent.schemaVersion();
    if (device.schema !== local) {
      return send(res, 409, {
        message: "This desktop app and the web system are on different versions. Update the desktop app, then link again.",
      });
    }
    const link: SyncLink = { cloudUrl, token: device.token, deviceId: device.deviceId, organizationId: device.organizationId };
    linkJob = { message: "Starting the download…", error: null, done: false };
    void agent
      .downloadAll(link, (message) => {
        if (linkJob) linkJob.message = message;
      })
      .then(() => {
        ctx.saveLink(link);
        linkJob = { message: "Your school is on this PC.", error: null, done: true };
      })
      .catch((err: Error) => {
        linkJob = { message: "", error: err.message, done: true };
      });
    return send(res, 202, { started: true });
  }
  send(res, 404, { message: "Not found" });
}

// One page for both linking and, once linked, sync status.
function page(defaultCloudUrl: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Sync with the web system</title>
<style>
  :root{--bg:#f6f7fb;--card:#fff;--fg:#1b2030;--muted:#667085;--border:#e4e7ef;--primary:#3340b5;--ok:#0f8a5f;--warn:#b26b00;--bad:#c0392b}
  @media (prefers-color-scheme:dark){:root{--bg:#10131c;--card:#181c28;--fg:#eef0f6;--muted:#98a1b3;--border:#2a3041;--primary:#7d87ff;--ok:#3ccf91;--warn:#f0b44c;--bad:#ff7a6b}}
  *{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 -apple-system,"Segoe UI",system-ui,sans-serif}
  main{max-width:560px;margin:48px auto;padding:0 16px}
  .card{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:28px;box-shadow:0 1px 2px rgba(0,0,0,.04)}
  h1{font-size:22px;margin:0 0 4px;letter-spacing:-.01em} p.sub{color:var(--muted);margin:0 0 22px}
  label{display:block;font-size:13px;font-weight:600;margin:14px 0 6px}
  input{width:100%;padding:10px 12px;border:1px solid var(--border);border-radius:10px;background:var(--bg);color:var(--fg);font:inherit}
  input:focus{outline:2px solid color-mix(in oklab,var(--primary) 40%,transparent);border-color:var(--primary)}
  .hint{font-size:12.5px;color:var(--muted);margin-top:4px}
  .cap{display:flex;gap:10px;align-items:center} .cap .img{height:46px;min-width:150px;border:1px solid var(--border);border-radius:10px;background:#fff;display:grid;place-items:center}
  button{font:inherit;border:0;border-radius:10px;padding:11px 16px;cursor:pointer}
  .primary{background:var(--primary);color:#fff;width:100%;margin-top:22px;font-weight:600} .primary:disabled{opacity:.6;cursor:default}
  .ghost{background:transparent;color:var(--primary);padding:8px 10px}
  .err{color:var(--bad);font-size:14px;margin-top:12px;min-height:20px}
  .row{display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid var(--border)} .row:last-child{border:0}
  .muted{color:var(--muted)} .pill{display:inline-flex;align-items:center;gap:6px;font-weight:600}
  .dot{width:9px;height:9px;border-radius:50%;background:currentColor}
  .ok{color:var(--ok)} .warn{color:var(--warn)} .bad{color:var(--bad)}
  .bar{height:6px;border-radius:6px;background:var(--border);overflow:hidden;margin:16px 0}
  .bar i{display:block;height:100%;width:35%;background:var(--primary);animation:s 1.2s ease-in-out infinite}
  @keyframes s{0%{transform:translateX(-100%)}100%{transform:translateX(300%)}}
  a{color:var(--primary)} ul{padding-left:18px;margin:8px 0} li{margin:4px 0;font-size:13.5px}
</style></head><body><main><div class="card" id="app">Loading…</div>
<p style="text-align:center;margin-top:18px"><a href="/dashboard">← Back to the ERP</a></p></main>
<script>
const app=document.getElementById('app');
const DEFAULT_URL=${JSON.stringify(defaultCloudUrl)};
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const ago=iso=>{if(!iso)return'never';const s=Math.round((Date.now()-new Date(iso))/1000);if(s<60)return'just now';const m=Math.round(s/60);if(m<60)return m+' min ago';const h=Math.round(m/60);return h<24?h+' h ago':Math.round(h/24)+' days ago'};
async function api(path,body){const r=await fetch(path,{method:body?'POST':'GET',headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined});const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.message||('Error '+r.status));return j}
let captchaId='';
async function loadCaptcha(){const url=document.getElementById('url').value.trim();const box=document.getElementById('capimg');
  if(!url){box.textContent='Enter the address first';return}
  box.textContent='Loading…';try{const c=await api('/desktop/api/captcha',{cloudUrl:url});captchaId=c.captchaId;box.innerHTML=c.svg}catch(e){box.textContent='Can\\'t reach it';document.getElementById('err').textContent=e.message}}
function linkForm(){app.innerHTML=\`<h1>Link to your school's web system</h1>
  <p class="sub">Sign in once as a school admin. This PC then downloads your school's data and keeps it in step with the web system, and keeps working when the internet is down.</p>
  <form id="f"><label for="url">Web system address</label><input id="url" placeholder="https://api.your-school.example" value="\${esc(DEFAULT_URL)}" required>
  <div class="hint">The address of your Ovexa Education API, from whoever set up your web system.</div>
  <label for="id">Admin email</label><input id="id" autocomplete="username" required>
  <label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" required>
  <label>Verify you're human</label><div class="cap"><div class="img" id="capimg">Enter the address first</div><button type="button" class="ghost" id="rc">↻ New code</button></div>
  <input id="ca" placeholder="Type the numbers above" style="margin-top:8px" required autocomplete="off">
  <label for="dn">Name for this PC</label><input id="dn" placeholder="Office PC">
  <div class="err" id="err"></div><button class="primary" id="go">Link and download</button></form>
  <p class="hint" style="margin-top:16px">Not now? <a href="/register">Set up a new school on this PC only</a>, or <a href="#" id="demo">try it with a demo school</a>. You can link a PC with no school data later from the sync status in the top bar.</p>\`;
  document.getElementById('demo').onclick=async e=>{e.preventDefault();app.innerHTML='<h1>Loading the demo school…</h1><p class="sub">Everest Academy &amp; College, with sample programs, classes, students and a login for each role. About half a minute.</p><div class="bar"><i></i></div>';
    try{await api('/desktop/api/demo',{});location.href='/desktop/demo'}catch(x){app.innerHTML='<h1>Couldn\\'t load the demo</h1><p class="bad">'+esc(x.message)+'</p><a href="/desktop/link">Back</a>'}};
  document.getElementById('url').addEventListener('change',loadCaptcha);document.getElementById('rc').onclick=loadCaptcha;
  if(DEFAULT_URL)loadCaptcha();
  document.getElementById('f').onsubmit=async e=>{e.preventDefault();const b=document.getElementById('go');const err=document.getElementById('err');err.textContent='';b.disabled=true;b.textContent='Signing in…';
    try{await api('/desktop/api/link',{cloudUrl:document.getElementById('url').value,identifier:document.getElementById('id').value,password:document.getElementById('pw').value,captchaId,captchaAnswer:document.getElementById('ca').value,deviceName:document.getElementById('dn').value});render()}
    catch(x){err.textContent=x.message;b.disabled=false;b.textContent='Link and download';loadCaptcha()}}}
async function render(){const s=await api('/desktop/status');
  if(s.linkJob&&!s.linkJob.done){app.innerHTML=\`<h1>Downloading your school</h1><p class="sub">Keep this window open. Large schools take a few minutes.</p><div class="bar"><i></i></div><p class="muted">\${esc(s.linkJob.message)}</p>\`;return setTimeout(render,1000)}
  if(s.linkJob&&s.linkJob.error){app.innerHTML=\`<h1>Linking didn't finish</h1><p class="bad">\${esc(s.linkJob.error)}</p><button class="primary" onclick="linkForm()">Try again</button>\`;return}
  if(!s.linked)return linkForm();
  const state={idle:['ok','Up to date'],syncing:['ok','Syncing…'],offline:['warn','Offline'],error:['bad','Sync problem']}[s.state]||['muted',s.state];
  app.innerHTML=\`<h1>Sync with the web system</h1><p class="sub">Changes made here and on the web reach each other within about 15 seconds while this PC is online.</p>
  <div class="row"><span class="muted">Status</span><span class="pill \${state[0]}"><span class="dot"></span>\${state[1]}</span></div>
  <div class="row"><span class="muted">Web system</span><span>\${esc(s.cloudUrl)}</span></div>
  <div class="row"><span class="muted">Last synced</span><span>\${ago(s.lastSyncAt)}</span></div>
  <div class="row"><span class="muted">Waiting to send</span><span>\${s.pending} change\${s.pending===1?'':'s'}</span></div>
  \${s.lastError?\`<p class="\${s.state==='offline'?'warn':'bad'}">\${esc(s.lastError)}</p>\`:''}
  \${s.failed.length?\`<p><b>Not accepted by the web system</b> (fix them on the web or here):</p><ul>\${s.failed.map(f=>\`<li>\${esc(f.table.replace(/_/g,' '))}: \${esc(f.message)}</li>\`).join('')}</ul>\`:''}
  <button class="primary" id="now">Sync now</button>\`;
  document.getElementById('now').onclick=async()=>{const b=document.getElementById('now');b.disabled=true;b.textContent='Syncing…';await api('/desktop/api/sync-now',{}).catch(()=>{});render()};
  clearTimeout(window.__t);window.__t=setTimeout(render,5000)}
render().catch(e=>{app.textContent=e.message});
</script></body></html>`;
}

// Demo logins (services/api/prisma/seed-demo.ts). Synthetic accounts in a
// fictional school, so listing the shared password here is fine.
export const DEMO_PASSWORD = "DemoPass123!";
export const DEMO_LOGINS: [string, string][] = [
  ["Organization Admin", "admin@everest-academy.demo"],
  ["Principal", "principal@everest-academy.demo"],
  ["Teacher", "teacher@everest-academy.demo"],
  ["Accountant", "accountant@everest-academy.demo"],
  ["Librarian", "librarian@everest-academy.demo"],
  ["Receptionist", "reception@everest-academy.demo"],
  ["Exam Coordinator", "exams@everest-academy.demo"],
  ["Parent/Guardian", "parent@everest-academy.demo"],
  ["Student", "everest-academy-college.STU-0001"],
];

function demoPage(loaded: boolean, linked: boolean): string {
  const rows = DEMO_LOGINS.map(
    ([role, login]) => `<tr><td>${role}</td><td><code>${login}</code></td></tr>`,
  ).join("");
  const body = loaded
    ? `<h1>Demo school</h1>
<p>Everest Academy &amp; College, a fictional school. Sign in as any of these; the password for all is <code>${DEMO_PASSWORD}</code>.</p>
<table>${rows}</table><a class="btn" href="/login">Go to sign in</a>`
    : linked
      ? `<h1>Demo school</h1><p>This PC is linked to your school's web system, so the demo school can't be added here.</p>`
      : `<h1>Try a demo school</h1>
<p>Adds Everest Academy &amp; College, a fictional school with sample programs, classes and students, and a login for each role (admin, principal, teacher, accountant, librarian, receptionist, exams, parent, student). It sits beside any school already on this PC and doesn't change it.</p>
<div id="err" style="color:#c0392b"></div><a class="btn" href="#" id="load">Load the demo school</a>
<script>document.getElementById('load').onclick=async e=>{e.preventDefault();const b=e.target;b.textContent='Loading… (about half a minute)';b.style.opacity=.7;
const r=await fetch('/desktop/api/demo',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
if(r.ok)location.reload();else{const j=await r.json().catch(()=>({}));document.getElementById('err').textContent=j.message||'Loading failed';b.textContent='Try again';b.style.opacity=1}}</script>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Demo school</title>
<style>
  :root{--bg:#f6f7fb;--card:#fff;--fg:#1b2030;--muted:#667085;--border:#e4e7ef;--primary:#3340b5}
  @media (prefers-color-scheme:dark){:root{--bg:#10131c;--card:#181c28;--fg:#eef0f6;--muted:#98a1b3;--border:#2a3041;--primary:#7d87ff}}
  body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 -apple-system,"Segoe UI",system-ui,sans-serif}
  main{max-width:620px;margin:48px auto;padding:0 16px}.card{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:28px}
  h1{font-size:22px;margin:0 0 4px}p{color:var(--muted);margin:0 0 18px}table{width:100%;border-collapse:collapse}
  td{padding:9px 0;border-bottom:1px solid var(--border)}td:first-child{color:var(--muted);width:42%}code{font:13.5px ui-monospace,Menlo,monospace}
  a.btn{display:block;text-align:center;margin-top:22px;background:var(--primary);color:#fff;text-decoration:none;padding:11px;border-radius:10px;font-weight:600}
</style></head><body><main><div class="card">${body}</div>
<p style="text-align:center;margin-top:18px"><a href="/dashboard" style="color:var(--primary)">← Back to the ERP</a></p></main></body></html>`;
}
