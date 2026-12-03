// Next's standalone output leaves out the static assets and public/
// (it expects a CDN to serve them). The desktop serves everything
// itself, so copy them next to the standalone server.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web");
const dist = path.join(web, ".next-desktop");
const server = path.join(dist, "standalone/apps/web");
if (!fs.existsSync(path.join(server, "server.js"))) {
  console.error("No standalone build found. Run the desktop web build first.");
  process.exit(1);
}
fs.cpSync(path.join(dist, "static"), path.join(server, ".next-desktop/static"), { recursive: true });
if (fs.existsSync(path.join(web, "public"))) {
  fs.cpSync(path.join(web, "public"), path.join(server, "public"), { recursive: true });
}
// Next's file tracing copies only the CommonJS half of some packages,
// but Node 24's require() follows their ESM export conditions. Copy
// those packages whole from the install they were traced from.
const WHOLE_PACKAGES = ["@swc/helpers"];
const repo = path.resolve(web, "../..");
for (const store of [path.join(dist, "standalone/node_modules/.pnpm")]) {
  if (!fs.existsSync(store)) continue;
  for (const entry of fs.readdirSync(store)) {
    for (const pkg of WHOLE_PACKAGES) {
      const target = path.join(store, entry, "node_modules", pkg);
      const source = path.join(repo, "node_modules/.pnpm", entry, "node_modules", pkg);
      if (fs.existsSync(target) && !fs.lstatSync(target).isSymbolicLink() && fs.existsSync(source)) {
        fs.cpSync(source, target, { recursive: true, dereference: true });
      }
    }
  }
}
for (const pkg of WHOLE_PACKAGES) {
  const target = path.join(dist, "standalone/node_modules", pkg);
  const source = path.join(repo, "node_modules", pkg);
  if (fs.existsSync(source)) fs.cpSync(source, target, { recursive: true, dereference: true });
}
console.log("Desktop web build ready:", server);
