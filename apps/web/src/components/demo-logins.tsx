"use client";

import { useEffect, useState } from "react";
import { UserRound } from "lucide-react";

// Desktop app only: when the demo school is loaded on this PC, lists its
// logins under the sign-in button. Clicking one fills the form. The list
// comes from the desktop gateway (/desktop/demo-logins), which answers
// only when the demo school exists, so the web system never shows it.

interface DemoLoginsData {
  password: string;
  logins: { role: string; login: string }[];
}

export function DemoLogins({ onPick }: { onPick: (identifier: string, password: string) => void }) {
  const [data, setData] = useState<DemoLoginsData | null>(null);

  useEffect(() => {
    if (!window.ovexaDesktop?.isDesktop) return;
    fetch("/desktop/demo-logins", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then(setData)
      .catch(() => {});
  }, []);

  if (!data) return null;

  return (
    <section className="mt-6 rounded-xl border border-dashed p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">Demo logins</h2>
        <span className="text-muted-foreground text-xs">
          Password <span className="font-mono">{data.password}</span>
        </span>
      </div>
      <p className="text-muted-foreground mt-0.5 text-xs">Everest Academy &amp; College. Pick one to fill in the form.</p>
      <ul className="mt-3 grid gap-1.5 sm:grid-cols-2">
        {data.logins.map((l) => (
          <li key={l.login}>
            <button
              type="button"
              onClick={() => onPick(l.login, data.password)}
              title={l.login}
              className="hover:bg-accent hover:border-primary/40 flex w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-colors"
            >
              <UserRound className="text-muted-foreground size-3.5 shrink-0" />
              <span className="truncate text-xs font-medium">{l.role}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
