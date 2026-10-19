"use client";

import { cn } from "@/lib/utils";

// Page-level tabs (Sawmill's Tabs): one section on screen at a time
// instead of one very long scrolling page. Scrolls sideways on a phone
// rather than wrapping. `count` shows a small number chip.
export function TabBar<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { id: T; label: string; count?: number }[];
  value: T;
  onChange: (id: T) => void;
}) {
  return (
    <div role="tablist" className="flex gap-1 overflow-x-auto border-b">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cn(
            "-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-sm font-medium transition-colors",
            value === t.id
              ? "border-primary text-foreground"
              : "text-muted-foreground hover:text-foreground border-transparent",
          )}
        >
          {t.label}
          {t.count !== undefined ? (
            <span className="bg-muted text-muted-foreground rounded-full px-1.5 text-xs">{t.count}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}
