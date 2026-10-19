import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

// Taller than the app's default h-8 input — easier to hit on a phone
// and easier to read for someone filling a form for the first time.
export const formInputClass = "h-10";

// One labelled form control: label (with a red * when required), the
// control itself, and underneath either the field's error (red) or a
// plain-language hint (grey) — never both. Pass `htmlFor` plus the
// same `id` on the control so clicking the label focuses it.
export function Field({
  label,
  htmlFor,
  required,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  required?: boolean;
  hint?: ReactNode;
  error?: string | false | null;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={htmlFor}>
        {label}
        {required ? (
          <span className="text-destructive" aria-hidden="true">
            *
          </span>
        ) : null}
      </Label>
      {children}
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : hint ? (
        <p className="text-muted-foreground text-xs">{hint}</p>
      ) : null}
    </div>
  );
}

// Every problem with a form at once, in plain words, shown after the
// first Save attempt — instead of a greyed-out Save button that gives
// no clue what's missing.
export function FormErrors({ errors }: { errors: string[] }) {
  if (!errors.length) return null;
  return (
    <div role="alert" className="border-destructive/30 bg-destructive/5 text-destructive rounded-lg border p-3 text-sm">
      <p className="font-medium">
        {errors.length === 1 ? "Please fix this before saving:" : `Please fix these ${errors.length} things before saving:`}
      </p>
      <ul className="mt-1 list-disc pl-5">
        {errors.map((e) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
    </div>
  );
}

// A small uppercase group heading that breaks a long form into
// scannable chunks (same style as the dashboard sidebar's headings).
export function FormSection({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">{title}</h3>
        {hint ? <p className="text-muted-foreground mt-0.5 text-xs">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}
