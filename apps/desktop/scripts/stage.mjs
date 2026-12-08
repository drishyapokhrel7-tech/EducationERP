// Gathers what the installed app runs into stage/, which electron-builder
// copies into the app's resources/ folder (see electron-builder.yml):
//
//   stage/api       the built API with its production node_modules and the
//                   Prisma engine for the target system
//   stage/web       the desktop web build (Next standalone server)
//   stage/postgres  the Postgres programs for the target system
//
//   node scripts/stage.mjs win|mac
//
// Build the API and the desktop web build first (pnpm build:api,
// pnpm build:web). Windows installers are built from a Mac: the API's
// only native module (argon2) ships Windows builds, Prisma downloads its
// Windows engine, and Postgres comes from the @embedded-postgres package
// for Windows.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const target = process.argv[2];
if (target !== "win" && target !== "mac") {
  console.error("Usage: node scripts/stage.mjs win|mac");
  process.exit(1);
}
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.resolve(desktop, "../..");
const stage = path.join(desktop, "stage");
const PG_VERSION = JSON.parse(fs.readFileSync(path.join(desktop, "package.json"), "utf8")).devDependencies[
  "embedded-postgres"
];

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", ...opts });
const must = (file, hint) => {
  if (!fs.existsSync(file)) {
    console.error(`Missing ${path.relative(repo, file)}. ${hint}`);
    process.exit(1);
  }
};

must(path.join(repo, "services/api/dist/src/main.js"), "Run pnpm build:api first.");
must(
  path.join(repo, "apps/web/.next-desktop/standalone/apps/web/server.js"),
  "Run pnpm build:web first.",
);
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });

// ---- API -------------------------------------------------------------
console.log("\n== API");
const api = path.join(stage, "api");
run("pnpm", ["--filter", "@education-erp/api", "deploy", "--prod", "--legacy", api], { cwd: repo });
const KEEP = new Set(["dist", "prisma", "node_modules", "package.json", "public", "tessdata", "eng.traineddata"]);
for (const entry of fs.readdirSync(api)) {
  if (!KEEP.has(entry)) fs.rmSync(path.join(api, entry), { recursive: true, force: true });
}
// The Prisma client for the target system only.
const schema = path.join(api, "prisma/schema.prisma");
const binaryTargets = target === "win" ? `["windows"]` : `["native"]`;
fs.writeFileSync(
  schema,
  fs
    .readFileSync(schema, "utf8")
    .replace(/provider = "prisma-client-js"/, `provider = "prisma-client-js"\n  binaryTargets = ${binaryTargets}`),
);
run(process.execPath, [path.join(api, "node_modules/prisma/build/index.js"), "generate", `--schema=${schema}`], {
  cwd: api,
});
// Build-time only: the Prisma CLI and its engines, TypeScript.
for (const pkg of ["prisma", "@prisma/engines", "typescript", ".bin"]) {
  fs.rmSync(path.join(api, "node_modules", pkg), { recursive: true, force: true });
}
if (target === "win") {
  // Other systems' builds of argon2.
  const prebuilds = path.join(api, "node_modules/argon2/prebuilds");
  for (const dir of fs.readdirSync(prebuilds)) {
    if (dir !== "win32-x64") fs.rmSync(path.join(prebuilds, dir), { recursive: true, force: true });
  }
}

// ---- Web -------------------------------------------------------------
console.log("\n== Web");
const web = path.join(stage, "web");
fs.cpSync(path.join(repo, "apps/web/.next-desktop/standalone"), web, { recursive: true, dereference: true });
if (target === "win") {
  // sharp (image optimizer, turned off for the desktop build) as built
  // for this Mac: of no use on Windows.
  for (const dir of [path.join(web, "node_modules"), path.join(web, "node_modules/.pnpm")]) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      if (entry === "sharp" || entry === "@img" || entry.startsWith("sharp@") || entry.startsWith("@img+")) {
        fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
      }
    }
  }
}

// Command shims (.bin) point at build tools that aren't shipped, and the
// installer packer stops at a link to nothing.
function dropBins(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.name === ".bin") fs.rmSync(full, { recursive: true, force: true });
    else if (entry.isSymbolicLink() && !fs.existsSync(full)) fs.rmSync(full, { force: true });
    else if (entry.isDirectory()) dropBins(full);
  }
}
dropBins(api);
dropBins(web);

// ---- Postgres --------------------------------------------------------
console.log("\n== Postgres");
const pgPackage = target === "win" ? "windows-x64" : `darwin-${process.arch}`;
let native = path.join(repo, "node_modules/@embedded-postgres", pgPackage, "native");
if (!fs.existsSync(native)) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "edu-pg-"));
  run("npm", ["pack", `@embedded-postgres/${pgPackage}@${PG_VERSION}`, "--pack-destination", tmp], { cwd: tmp });
  const tgz = fs.readdirSync(tmp).find((f) => f.endsWith(".tgz"));
  run("tar", ["-xzf", path.join(tmp, tgz), "-C", tmp]);
  native = path.join(tmp, "package/native");
}
fs.cpSync(native, path.join(stage, "postgres"), { recursive: true, verbatimSymlinks: true });

const size = execFileSync("du", ["-sh", stage]).toString().split("\t")[0];
console.log(`\nStaged for ${target}: ${stage} (${size})`);
