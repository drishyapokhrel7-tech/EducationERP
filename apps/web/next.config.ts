import path from "node:path";
import type { NextConfig } from "next";

// DESKTOP_BUILD=1 (apps/desktop's build:web) makes a self-contained
// server for the desktop app, in its own folder so it never clobbers
// the normal `next dev`/`next build` output.
const desktop = process.env.DESKTOP_BUILD === "1";

const nextConfig: NextConfig = desktop
  ? {
      output: "standalone",
      distDir: ".next-desktop",
      outputFileTracingRoot: path.join(__dirname, "../.."),
    }
  : {};

export default nextConfig;
