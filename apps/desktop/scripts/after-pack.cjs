// electron-builder hook: copies stage/ (scripts/stage.mjs) into the app's
// resources folder. Not done with extraResources, because electron-builder
// leaves every node_modules folder out of those, and the API and web
// server need theirs.
const fs = require("node:fs");
const path = require("node:path");

exports.default = async function afterPack(context) {
  const resources =
    context.electronPlatformName === "darwin"
      ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents", "Resources")
      : path.join(context.appOutDir, "resources");
  const stage = path.join(__dirname, "..", "stage");
  for (const dir of ["api", "web", "postgres"]) {
    const from = path.join(stage, dir);
    if (!fs.existsSync(from)) throw new Error(`stage/${dir} is missing: run scripts/stage.mjs first.`);
    fs.cpSync(from, path.join(resources, dir), { recursive: true, verbatimSymlinks: true });
  }
};
