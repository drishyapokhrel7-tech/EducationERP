import * as React from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/utils";

// Icon-chip color per card, so a row of figures reads at a glance
// instead of as six identical boxes. "primary" is the old look.
const TONES = {
  primary: "bg-primary/10 text-primary",
  blue: "bg-chart-1/12 text-chart-1",
  teal: "bg-chart-2/12 text-chart-2",
  green: "bg-chart-3/12 text-chart-3",
  amber: "bg-chart-4/15 text-chart-4",
  pink: "bg-chart-5/12 text-chart-5",
} as const;

export type StatTone = keyof typeof TONES;

export interface StatCardProps extends React.ComponentProps<"div"> {
  label: string;
  value: string | number;
  icon?: React.ReactNode;
  hint?: string;
  // Optional — true when the count behind this card failed to load
  // rather than still being in flight. A caller that reads SWR's
  // `.data` through a `?? 0`/`.length` fallback can't otherwise tell
  // "still loading" from "permanently failed" apart — both silently
  // render as a plain 0, indistinguishable from a genuinely empty
  // count (surfaced against this project's own well-documented
  // ambient Neon latency, where a request can fail outright rather
  // than just being slow). Renders "—" instead of `value` and a
  // clickable retry in place of `hint`. Every existing caller that
  // doesn't pass this keeps today's exact behavior.
  error?: boolean;
  onRetry?: () => void;
  tone?: StatTone;
  // Optional — makes the whole card a link to the page that owns the
  // figure, with a small arrow hint.
  href?: string;
}

function StatCard({
  label,
  value,
  icon,
  hint,
  error,
  onRetry,
  tone = "primary",
  href,
  className,
  ...props
}: StatCardProps) {
  const card = (
    <div
      data-slot="stat-card"
      className={cn(
        "group/stat relative flex h-full items-start justify-between gap-3 rounded-xl border border-border/60 bg-card p-4 shadow-sm transition-all",
        href && "hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-md",
        className,
      )}
      {...props}
    >
      <div className="flex flex-col gap-1">
        <span className="text-muted-foreground text-xs font-medium">{label}</span>
        <span className="text-2xl font-semibold tracking-tight">{error ? "—" : value}</span>
        {error ? (
          <button
            type="button"
            onClick={onRetry}
            className="text-destructive text-left text-xs underline underline-offset-2"
          >
            Couldn&apos;t load — retry
          </button>
        ) : hint ? (
          <span className="text-muted-foreground text-xs">{hint}</span>
        ) : null}
      </div>
      {icon ? (
        <div className={cn("flex size-10 shrink-0 items-center justify-center rounded-xl", TONES[tone])}>{icon}</div>
      ) : null}
      {href ? (
        <ArrowUpRight className="text-muted-foreground/0 group-hover/stat:text-muted-foreground absolute right-2 bottom-2 size-3.5 transition-colors" />
      ) : null}
    </div>
  );
  // A link wrapping the retry button would swallow its click, so an
  // errored card stays a plain card.
  return href && !error ? (
    <Link href={href} className="block rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
      {card}
    </Link>
  ) : (
    card
  );
}

export { StatCard };
