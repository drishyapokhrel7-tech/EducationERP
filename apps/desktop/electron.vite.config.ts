import { resolve } from "node:path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";

// Main process + preload only. The UI is the real web app (apps/web),
// served by the built-in gateway, so there is no renderer bundle here.
export default defineConfig({
  // pg is bundled in, so the installed app needs no node_modules.
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ["pg"] })],
    build: {
      rollupOptions: {
        input: resolve(__dirname, "electron/main/index.ts"),
        external: ["pg-native"],
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { input: resolve(__dirname, "electron/preload/index.ts") } },
  },
});
