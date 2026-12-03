import { contextBridge } from "electron";

// Lets the web UI tell it is running inside the desktop app (to show the
// sync status and desktop-only actions). Nothing else is exposed.
contextBridge.exposeInMainWorld("ovexaDesktop", {
  isDesktop: true,
  platform: process.platform,
});
