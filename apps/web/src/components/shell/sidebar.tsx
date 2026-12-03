"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronsLeft, ChevronsRight, GraduationCap, LogOut, Search, X } from "lucide-react";
import type { SafeUser } from "@education-erp/api-client";
import { cn } from "@/lib/utils";
import { HOME_ITEM, NAV_GROUPS, isActivePath, type NavItem } from "./nav-config";

// A collapsed group re-expanding on every single page navigation was
// its own UX audit finding — this persists the per-viewer choice
// across page loads, same "browser-local, per-viewer convenience"
// class of state as everything else this app keeps in localStorage.
const NAV_GROUPS_STORAGE_KEY = "education-erp.nav-groups-open";

function loadStoredOpenGroups(): Record<string, boolean> | null {
  try {
    const raw = window.localStorage.getItem(NAV_GROUPS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : null;
  } catch {
    return null;
  }
}

function NavLink({
  item,
  active,
  collapsed,
}: {
  item: NavItem;
  active: boolean;
  collapsed: boolean;
}) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      title={collapsed ? item.label : undefined}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group/nav relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors",
        collapsed && "justify-center px-0",
        active
          ? "bg-sidebar-primary/15 text-sidebar-foreground font-medium"
          : "text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground",
      )}
    >
      {active ? (
        <span className="bg-sidebar-primary absolute top-1.5 bottom-1.5 left-0 w-1 rounded-r-full" aria-hidden="true" />
      ) : null}
      <Icon
        className={cn(
          "size-[18px] shrink-0 transition-colors",
          active ? "text-sidebar-primary" : "text-sidebar-foreground/55 group-hover/nav:text-sidebar-foreground",
        )}
      />
      {collapsed ? null : <span className="truncate">{item.label}</span>}
    </Link>
  );
}

// Left navigation. Below md it is an off-canvas drawer (opened by the
// header's menu button); at md and up it is always visible and can be
// narrowed to an icon rail, remembered per browser by the layout.
export function Sidebar({
  pathname,
  user,
  mobileOpen,
  collapsed,
  onCloseMobile,
  onToggleCollapsed,
  onLogout,
}: {
  pathname: string | null;
  user: SafeUser;
  mobileOpen: boolean;
  collapsed: boolean;
  onCloseMobile: () => void;
  onToggleCollapsed: () => void;
  onLogout: () => void;
}) {
  // Every group starts expanded — grouping is for scanability, not to
  // hide modules by default. Collapsing is a per-group user choice.
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(NAV_GROUPS.map((g) => [g.label, true])),
  );
  const [filter, setFilter] = useState("");

  // localStorage doesn't exist during SSR, so this can't run until the
  // client has actually mounted.
  useEffect(() => {
    const stored = loadStoredOpenGroups();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (stored) setOpenGroups((prev) => ({ ...prev, ...stored }));
  }, []);

  function toggleGroup(label: string) {
    setOpenGroups((prev) => {
      const next = { ...prev, [label]: !(prev[label] ?? true) };
      try {
        window.localStorage.setItem(NAV_GROUPS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Storage unavailable (private browsing, quota) — the toggle
        // still works for this page view, it just won't persist.
      }
      return next;
    });
  }

  // "Find a module" — 40+ modules is a lot to scan, so typing narrows
  // the list (matching a module or its group name) and opens every
  // group that still has a match.
  const query = filter.trim().toLowerCase();
  const groups = useMemo(
    () =>
      query
        ? NAV_GROUPS.map((g) => ({
            ...g,
            items: g.label.toLowerCase().includes(query)
              ? g.items
              : g.items.filter((i) => i.label.toLowerCase().includes(query)),
          })).filter((g) => g.items.length > 0)
        : NAV_GROUPS,
    [query],
  );

  // The drawer always shows full labels; only the desktop rail collapses.
  const rail = collapsed && !mobileOpen;
  const initials = `${user.firstName[0] ?? ""}${user.lastName[0] ?? ""}`.toUpperCase();

  return (
    <aside
      className={cn(
        "bg-sidebar text-sidebar-foreground border-sidebar-border fixed inset-y-0 left-0 z-50 flex w-72 flex-col border-r transition-[transform,width] duration-200 md:sticky md:top-0 md:z-auto md:h-screen md:translate-x-0",
        mobileOpen ? "translate-x-0" : "-translate-x-full",
        rail ? "md:w-[72px]" : "md:w-64",
      )}
    >
      <div className={cn("flex h-16 shrink-0 items-center gap-3 px-4", rail && "md:justify-center md:px-0")}>
        <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[oklch(0.62_0.19_262)] to-[oklch(0.55_0.2_300)] shadow-lg shadow-black/20">
          <GraduationCap className="size-5 text-white" />
        </div>
        {rail ? null : (
          <div className="min-w-0 flex-1 leading-tight">
            <p className="font-heading truncate font-semibold">Ovexa Education</p>
            <p className="text-sidebar-foreground/50 text-xs">School &amp; college ERP</p>
          </div>
        )}
        <button
          type="button"
          onClick={onCloseMobile}
          className="text-sidebar-foreground/60 hover:text-sidebar-foreground rounded-md p-1 md:hidden"
          aria-label="Close menu"
        >
          <X className="size-5" />
        </button>
      </div>

      {rail ? null : (
        <div className="px-3 pb-2">
          <label className="relative block">
            <span className="sr-only">Find a module</span>
            <Search className="text-sidebar-foreground/40 pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setFilter("")}
              placeholder="Find a module…"
              className="bg-sidebar-accent/60 placeholder:text-sidebar-foreground/40 focus:ring-sidebar-ring/60 w-full rounded-lg border border-transparent py-2 pr-3 pl-9 text-sm outline-none focus:ring-2"
            />
          </label>
        </div>
      )}

      <nav className="nav-scroll flex flex-1 flex-col gap-0.5 overflow-y-auto px-3 pb-3">
        {query ? null : (
          <NavLink item={HOME_ITEM} active={isActivePath(pathname, HOME_ITEM.href)} collapsed={rail} />
        )}

        {groups.length === 0 ? (
          <p className="text-sidebar-foreground/50 px-3 py-4 text-sm">No module matches “{filter}”.</p>
        ) : null}

        {groups.map((group) => {
          const isOpen = query ? true : rail || (openGroups[group.label] ?? true);
          return (
            <div key={group.label} className={cn("mt-3", rail && "mt-2 border-t border-white/5 pt-2")}>
              {rail ? null : (
                <button
                  type="button"
                  onClick={() => toggleGroup(group.label)}
                  className="text-sidebar-foreground/45 hover:text-sidebar-foreground/80 flex w-full items-center justify-between px-3 pb-1 text-[11px] font-semibold tracking-wider uppercase"
                  aria-expanded={isOpen}
                >
                  {group.label}
                  <ChevronDown className={cn("size-3.5 transition-transform", !isOpen && "-rotate-90")} />
                </button>
              )}
              {isOpen ? (
                <div className="flex flex-col gap-0.5">
                  {group.items.map((item) => (
                    <NavLink
                      key={item.href}
                      item={item}
                      active={isActivePath(pathname, item.href)}
                      collapsed={rail}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </nav>

      <div className="border-sidebar-border shrink-0 border-t p-3">
        <div className={cn("flex items-center gap-3 rounded-lg p-2", rail && "md:flex-col md:p-0")}>
          <div
            className="bg-sidebar-primary/20 text-sidebar-primary flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-semibold"
            title={rail ? `${user.firstName} ${user.lastName}` : undefined}
          >
            {initials}
          </div>
          {rail ? null : (
            <div className="min-w-0 flex-1 leading-tight">
              <p className="truncate text-sm font-medium">
                {user.firstName} {user.lastName}
              </p>
              <p className="text-sidebar-foreground/50 truncate text-xs">{user.username ?? user.email}</p>
            </div>
          )}
          <button
            type="button"
            onClick={onLogout}
            title="Log out"
            aria-label="Log out"
            className="text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-foreground rounded-md p-2"
          >
            <LogOut className="size-4" />
          </button>
        </div>
        <button
          type="button"
          onClick={onToggleCollapsed}
          className="text-sidebar-foreground/50 hover:bg-sidebar-accent hover:text-sidebar-foreground mt-1 hidden w-full items-center justify-center gap-2 rounded-lg py-2 text-xs md:flex"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? <ChevronsRight className="size-4" /> : <ChevronsLeft className="size-4" />}
          {collapsed ? null : "Collapse"}
        </button>
      </div>
    </aside>
  );
}
