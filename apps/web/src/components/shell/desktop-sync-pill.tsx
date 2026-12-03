"use client";

import { useEffect, useState } from "react";
import { CloudOff, CloudAlert, RefreshCw, Cloud, Link2 } from "lucide-react";
import { cn } from "@/lib/utils";

// Desktop app only (window.ovexaDesktop, set by apps/desktop's preload):
// shows whether this PC is in step with the school's web system. The
// status comes from the desktop gateway's /desktop/status; the pill
// opens the desktop's own Sync page.

interface SyncStatus {
  linked: boolean;
  state: "unlinked" | "idle" | "syncing" | "offline" | "error";
  lastSyncAt: string | null;
  pending: number;
  failed: unknown[];
}

declare global {
  interface Window {
    ovexaDesktop?: { isDesktop: boolean; platform: string };
  }
}

function ago(iso: string | null): string {
  if (!iso) return "";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

export function DesktopSyncPill() {
  const [status, setStatus] = useState<SyncStatus | null>(null);

  useEffect(() => {
    if (!window.ovexaDesktop?.isDesktop) return;
    let alive = true;
    const load = () =>
      fetch("/desktop/status", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((s: SyncStatus | null) => alive && setStatus(s))
        .catch(() => {});
    void load();
    const timer = setInterval(load, 10_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  if (!status) return null;

  const waiting = status.pending > 0 ? ` · ${status.pending} waiting` : "";
  const view = !status.linked
    ? { icon: Link2, text: "Link to web", tone: "text-muted-foreground", title: "This PC isn't linked to your school's web system" }
    : status.state === "offline"
      ? { icon: CloudOff, text: `Offline${waiting}`, tone: "text-amber-600 dark:text-amber-400", title: "Changes are kept on this PC and sent when it's back online" }
      : status.state === "error" || status.failed.length > 0
        ? { icon: CloudAlert, text: "Sync problem", tone: "text-red-600 dark:text-red-400", title: "Open Sync to see what didn't go through" }
        : status.state === "syncing"
          ? { icon: RefreshCw, text: "Syncing…", tone: "text-primary", title: "Syncing with the web system" }
          : { icon: Cloud, text: `Synced ${ago(status.lastSyncAt)}${waiting}`, tone: "text-emerald-600 dark:text-emerald-400", title: "In step with the web system" };
  const Icon = view.icon;

  return (
    <a
      href="/desktop/sync"
      title={view.title}
      className={cn(
        "hover:bg-accent hidden h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors md:inline-flex",
        view.tone,
      )}
    >
      <Icon className={cn("size-3.5", status.state === "syncing" && "animate-spin")} />
      <span className="whitespace-nowrap">{view.text}</span>
    </a>
  );
}
