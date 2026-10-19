import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  align?: "right";
  // The column shown as the card's bold heading on a phone; the rest
  // become "label: value" rows underneath it.
  primary?: boolean;
}

// A list that is a real table on a desktop and turns each row into a
// stacked card on a phone (Sawmill's responsive-table pattern) — no
// sideways scrolling, and every value keeps its label. `actions`
// renders per-row buttons in a trailing column / at the card's foot.
export function DataTable<T extends { id: string }>({
  rows,
  columns,
  actions,
  empty,
}: {
  rows: T[];
  columns: Column<T>[];
  actions?: (row: T) => ReactNode;
  empty: ReactNode;
}) {
  if (rows.length === 0) {
    return (
      <div className="text-muted-foreground rounded-lg border border-dashed p-8 text-center text-sm">{empty}</div>
    );
  }
  const primary = columns.find((c) => c.primary) ?? columns[0];
  const secondary = columns.filter((c) => c !== primary);

  return (
    <>
      <div className="hidden overflow-x-auto rounded-lg border md:block">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-muted-foreground text-xs">
            <tr>
              {columns.map((c) => (
                <th key={c.key} className={cn("px-3 py-2 text-left font-medium", c.align === "right" && "text-right")}>
                  {c.header}
                </th>
              ))}
              {actions ? <th className="px-3 py-2" /> : null}
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((row) => (
              <tr key={row.id} className="hover:bg-muted/30">
                {columns.map((c) => (
                  <td key={c.key} className={cn("px-3 py-2.5 align-middle", c.align === "right" && "text-right")}>
                    {c.render(row)}
                  </td>
                ))}
                {actions ? <td className="px-3 py-2.5 text-right whitespace-nowrap">{actions(row)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="space-y-3 md:hidden">
        {rows.map((row) => (
          <li key={row.id} className="space-y-2 rounded-lg border p-3">
            <div className="font-medium">{primary.render(row)}</div>
            <dl className="space-y-1 text-sm">
              {secondary.map((c) => (
                <div key={c.key} className="flex items-start justify-between gap-3">
                  <dt className="text-muted-foreground shrink-0">{c.header}</dt>
                  <dd className="text-right">{c.render(row)}</dd>
                </div>
              ))}
            </dl>
            {actions ? <div className="flex flex-wrap justify-end gap-2 pt-1">{actions(row)}</div> : null}
          </li>
        ))}
      </ul>
    </>
  );
}
