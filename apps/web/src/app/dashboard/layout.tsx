"use client";

import { useEffect, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { ChevronRight, GraduationCap, Menu } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NotificationBell } from "@/components/notification-bell";
import { GlobalSearchBox } from "@/components/global-search-box";
import { UserProfilePopover } from "@/components/user-profile-popover";
import { Sidebar } from "@/components/shell/sidebar";
import { ThemeToggle } from "@/components/shell/theme-toggle";
import { DesktopSyncPill } from "@/components/shell/desktop-sync-pill";
import { findNavItem } from "@/components/shell/nav-config";
import { useAuth } from "@/lib/auth-context";

const SIDEBAR_COLLAPSED_STORAGE_KEY = "education-erp.sidebar-collapsed";

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  // Below md the sidebar is an off-canvas drawer toggled by the
  // header's menu button; at md and up it is always visible.
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  // Closes the drawer after following a link, so navigating on mobile
  // doesn't leave it open over the new page.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setMobileNavOpen(false), [pathname]);
  // Desktop-only icon rail, remembered per browser.
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setCollapsed(window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === "1");
    } catch {
      // Storage unavailable — stays expanded.
    }
  }, []);
  function toggleCollapsed() {
    setCollapsed((c) => {
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, c ? "0" : "1");
      } catch {
        // Storage unavailable — the toggle still works for this page view.
      }
      return !c;
    });
  }
  // On a cold full-page load, useSyncExternalStore's client snapshot isn't
  // guaranteed to have replaced the (always-null) server snapshot before
  // this component's effects run — observed in practice as a real bug:
  // a valid logged-in session got redirected to /login on any fresh load
  // of a nested dashboard route. `mounted` defers the redirect decision
  // to a render that's unambiguously past hydration.
  const [mounted, setMounted] = useState(false);
  // Intentional one-shot post-hydration flag, not a derived/external-state
  // read — see comment above for why this needs to exist at all.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (mounted && !user) {
      router.replace("/login");
    }
  }, [mounted, user, router]);

  if (!mounted || !user) {
    return (
      <main className="flex flex-1 flex-col items-center justify-center gap-3">
        <div className="bg-primary/10 text-primary flex size-12 animate-pulse items-center justify-center rounded-2xl">
          <GraduationCap className="size-6" />
        </div>
        <p className="text-muted-foreground text-sm">Loading your workspace…</p>
      </main>
    );
  }

  const current = findNavItem(pathname);

  return (
    <div className="flex min-h-screen flex-1">
      {mobileNavOpen ? (
        <div
          className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm md:hidden"
          onClick={() => setMobileNavOpen(false)}
          aria-hidden="true"
        />
      ) : null}
      <Sidebar
        pathname={pathname}
        user={user}
        mobileOpen={mobileNavOpen}
        collapsed={collapsed}
        onCloseMobile={() => setMobileNavOpen(false)}
        onToggleCollapsed={toggleCollapsed}
        onLogout={() => logout().then(() => router.push("/login"))}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="bg-background/80 supports-[backdrop-filter]:bg-background/70 sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b px-4 backdrop-blur md:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              className="shrink-0 md:hidden"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open menu"
            >
              <Menu className="size-5" />
            </Button>
            {/* Where am I: module group › page, so a page deep in a
                40-module app always says which part of it this is. */}
            <nav aria-label="Breadcrumb" className="hidden min-w-0 items-center gap-1.5 text-sm sm:flex">
              <Link href="/dashboard" className="text-muted-foreground hover:text-foreground shrink-0">
                Home
              </Link>
              {current ? (
                <>
                  <ChevronRight className="text-muted-foreground/60 size-3.5 shrink-0" />
                  <span className="text-muted-foreground hidden shrink-0 lg:inline">{current.group.label}</span>
                  <ChevronRight className="text-muted-foreground/60 hidden size-3.5 shrink-0 lg:inline" />
                  <span className="truncate font-medium">{current.item.label}</span>
                </>
              ) : null}
            </nav>
          </div>
          <div className="flex min-w-0 flex-1 items-center justify-end gap-1 sm:gap-2">
            <div className="min-w-0 flex-1 sm:max-w-xs sm:flex-none">
              <GlobalSearchBox />
            </div>
            <DesktopSyncPill />
            <ThemeToggle />
            <NotificationBell />
            <UserProfilePopover user={user} />
          </div>
        </header>
        <main className="min-w-0 flex-1 overflow-x-hidden p-4 md:p-6 lg:p-8">{children}</main>
      </div>
    </div>
  );
}
