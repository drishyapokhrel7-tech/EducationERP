"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// Sawmill-style modal form shell: a title bar, a scrolling body, and a
// pinned footer for Cancel/Save so the action buttons never scroll out
// of sight on a long form. On a phone it slides up as a bottom sheet.
// Escape and a click on the dim backdrop both close it — but only a
// press that *starts* on the backdrop, so finishing a drag-select
// outside the dialog can't dismiss it mid-gesture.
//
// z-40 on purpose: PersonPicker's portaled option list is z-50, so a
// picker opened inside a modal always draws above it.
export function Modal({
  title,
  description,
  onClose,
  children,
  footer,
  wide,
}: {
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cn(
          "bg-background flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-2xl shadow-xl sm:rounded-2xl",
          wide ? "sm:max-w-4xl" : "sm:max-w-lg",
        )}
      >
        <div className="flex items-start justify-between gap-3 border-b px-5 py-4">
          <div className="min-w-0">
            <h2 className="font-heading text-lg font-semibold">{title}</h2>
            {description ? <p className="text-muted-foreground mt-0.5 text-sm">{description}</p> : null}
          </div>
          <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label="Close">
            <X className="size-4" />
          </Button>
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer ? (
          <div className="bg-muted/40 flex flex-wrap items-center justify-end gap-2 border-t px-5 py-3">{footer}</div>
        ) : null}
      </div>
    </div>
  );
}
