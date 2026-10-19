"use client";

import { useState, type ReactNode } from "react";
import useSWR from "swr";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { DataTable } from "@/components/ui/data-table";
import { Field, formInputClass } from "@/components/ui/form-field";
import { PageHeader } from "@/components/ui/page-header";
import { TabBar } from "@/components/ui/tab-bar";
import { api } from "@/lib/api";
import { BS_MONTHS, bsMonthRange, bsToAd, fiscalYear, fmtBs, todayBs } from "@/lib/bs";
import { todayLocalDateString } from "@/lib/local-date";
import { cn } from "@/lib/utils";

type Tab = "pl" | "bs" | "tb" | "ledger" | "vat";

// Indian/Nepali digit grouping: 12,34,567.00
function npr(value: number | string | null | undefined, dp = 2): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return "—";
  const [int, dec] = Math.abs(n).toFixed(dp).split(".");
  const last3 = int.slice(-3);
  const rest = int.slice(0, -3);
  const grouped = (rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," : "") + last3;
  return (n < 0 ? "-" : "") + grouped + (dp ? "." + dec : "");
}

const shortDate = (iso: string) => iso.slice(0, 10);

// Quick period picks first (the two fiscal years, any recent Nepali
// month — VAT returns and monthly reviews follow BS months), then exact
// dates with their Nepali equivalent underneath. `asOf` is the
// single-date version used by the Balance Sheet and Trial Balance.
function PeriodBar({
  from,
  to,
  onFrom,
  onTo,
  asOf,
}: {
  from?: string;
  to: string;
  onFrom?: (v: string) => void;
  onTo: (v: string) => void;
  asOf?: boolean;
}) {
  const today = todayLocalDateString();
  const now = todayBs();
  const current = fiscalYear(today);
  const previous = fiscalYear(bsToAd(now.y - 1, now.m, 1));
  const months = Array.from({ length: 12 }, (_, i) => {
    let y = now.y;
    let m = now.m - i;
    while (m < 1) {
      m += 12;
      y--;
    }
    return { y, m };
  });

  return (
    <div className="no-print mb-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {asOf ? (
          <>
            <Button type="button" size="sm" variant="outline" onClick={() => onTo(today)}>
              Today
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => onTo(previous.to)}>
              End of FY {previous.label}
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                onFrom?.(current.from);
                onTo(today);
              }}
            >
              FY {current.label} (so far)
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                onFrom?.(previous.from);
                onTo(previous.to);
              }}
            >
              FY {previous.label}
            </Button>
            <NativeSelect
              className="h-7 w-44"
              placeholder="Nepali month…"
              value=""
              onChange={(v) => {
                const [y, m] = v.split("-").map(Number);
                const [f, t] = bsMonthRange(y, m);
                onFrom?.(f);
                onTo(t);
              }}
              options={months.map((x) => ({ value: `${x.y}-${x.m}`, label: `${BS_MONTHS[x.m - 1]} ${x.y}` }))}
            />
          </>
        )}
        <Button type="button" size="sm" variant="outline" className="ml-auto" onClick={() => window.print()}>
          <Printer /> Print
        </Button>
      </div>
      <div className="flex flex-wrap gap-4">
        {!asOf && onFrom && from ? (
          <Field label="From" htmlFor="rep-from" hint={fmtBs(from)} className="w-44">
            <Input id="rep-from" type="date" className={formInputClass} value={from} onChange={(e) => e.target.value && onFrom(e.target.value)} />
          </Field>
        ) : null}
        <Field label={asOf ? "As of" : "To"} htmlFor="rep-to" hint={fmtBs(to)} className="w-44">
          <Input id="rep-to" type="date" className={formInputClass} value={to} onChange={(e) => e.target.value && onTo(e.target.value)} />
        </Field>
      </div>
    </div>
  );
}

function StatementSection({
  title,
  rows,
  total,
  totalLabel,
}: {
  title: string;
  rows: { id: string; code: string; name: string; amount: number }[];
  total: number;
  totalLabel: string;
}) {
  return (
    <>
      <tr className="bg-muted/50">
        <td colSpan={2} className="px-3 py-2 text-xs font-semibold tracking-wide uppercase">
          {title}
        </td>
      </tr>
      {rows.length === 0 ? (
        <tr>
          <td colSpan={2} className="text-muted-foreground px-3 py-2 text-sm">
            Nothing recorded.
          </td>
        </tr>
      ) : (
        rows.map((r) => (
          <tr key={r.id} className="border-b">
            <td className="px-3 py-2">
              <span className="text-muted-foreground mr-2 text-xs">{r.code}</span>
              {r.name}
            </td>
            <td className="px-3 py-2 text-right tabular-nums">{npr(r.amount)}</td>
          </tr>
        ))
      )}
      <tr className="font-semibold">
        <td className="px-3 py-2">{totalLabel}</td>
        <td className="px-3 py-2 text-right tabular-nums">{npr(total)}</td>
      </tr>
    </>
  );
}

function Statement({ children }: { children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-sm">
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Loading({ error, retry }: { error: unknown; retry: () => void }) {
  return error ? (
    <p className="text-destructive text-sm">
      Couldn&apos;t load this report —{" "}
      <button type="button" className="underline" onClick={retry}>
        try again
      </button>
    </p>
  ) : (
    <p className="text-muted-foreground text-sm">Loading…</p>
  );
}

function Figure({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={cn("rounded-lg border p-3", strong && "bg-muted/50")}>
      <p className="text-muted-foreground text-xs">{label}</p>
      <p className={cn("text-lg tabular-nums", strong ? "font-semibold" : "font-medium")}>{value}</p>
    </div>
  );
}

function ProfitLoss({ from, to }: { from: string; to: string }) {
  const { data, error, mutate } = useSWR(["rep-pl", from, to], () => api.getIncomeStatement(from, to));
  if (!data) return <Loading error={error} retry={() => mutate()} />;
  return (
    <Statement>
      <StatementSection
        title="Income"
        rows={data.income.map((r) => ({ id: r.account.id, code: r.account.code, name: r.account.name, amount: r.amount }))}
        total={data.totalIncome}
        totalLabel="Total income"
      />
      <StatementSection
        title="Expenses"
        rows={data.expenses.map((r) => ({ id: r.account.id, code: r.account.code, name: r.account.name, amount: r.amount }))}
        total={data.totalExpenses}
        totalLabel="Total expenses"
      />
      <tr className="bg-muted/50 font-semibold">
        <td className="px-3 py-2.5">{data.netIncome >= 0 ? "Net profit (surplus)" : "Net loss (deficit)"}</td>
        <td className={cn("px-3 py-2.5 text-right tabular-nums", data.netIncome >= 0 ? "text-success" : "text-destructive")}>{npr(data.netIncome)}</td>
      </tr>
    </Statement>
  );
}

function BalanceSheet({ asOf }: { asOf: string }) {
  const { data, error, mutate } = useSWR(["rep-bs", asOf], () => api.getBalanceSheet(asOf));
  if (!data) return <Loading error={error} retry={() => mutate()} />;
  const toRows = (rows: { account: { id: string; code: string; name: string }; balance: number }[]) =>
    rows.map((r) => ({ id: r.account.id, code: r.account.code, name: r.account.name, amount: r.balance }));
  return (
    <div className="space-y-3">
      {!data.balanced ? (
        <p role="alert" className="border-destructive/30 bg-destructive/5 text-destructive rounded-lg border p-3 text-sm">
          The books are out of balance — check any manual journal entries.
        </p>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-2">
        <Statement>
          <StatementSection title="Assets" rows={toRows(data.assets)} total={data.totalAssets} totalLabel="Total assets" />
        </Statement>
        <Statement>
          <StatementSection title="Liabilities" rows={toRows(data.liabilities)} total={data.totalLiabilities} totalLabel="Total liabilities" />
          <StatementSection
            title="Capital & reserves"
            rows={[...toRows(data.equity), { id: "retained", code: "", name: "Surplus / (deficit) to date", amount: data.retainedEarnings }]}
            total={data.totalEquity}
            totalLabel="Total capital"
          />
          <tr className="bg-muted/50 font-semibold">
            <td className="px-3 py-2.5">Liabilities + capital</td>
            <td className="px-3 py-2.5 text-right tabular-nums">{npr(data.totalLiabilities + data.totalEquity)}</td>
          </tr>
        </Statement>
      </div>
    </div>
  );
}

function TrialBalance({ asOf }: { asOf: string }) {
  const { data, error, mutate } = useSWR(["rep-tb", asOf], () => api.getTrialBalance(asOf));
  if (!data) return <Loading error={error} retry={() => mutate()} />;
  return (
    <div className="space-y-3">
      <DataTable
        rows={data.rows.map((r) => ({ ...r, id: r.account.id }))}
        empty="No entries posted yet."
        columns={[
          { key: "code", header: "Code", render: (r) => r.account.code },
          { key: "name", header: "Account", primary: true, render: (r) => r.account.name },
          { key: "debit", header: "Debit", align: "right", render: (r) => (r.debit ? npr(r.debit) : "") },
          { key: "credit", header: "Credit", align: "right", render: (r) => (r.credit ? npr(r.credit) : "") },
        ]}
      />
      <div className="flex flex-wrap justify-end gap-x-8 gap-y-1 text-sm">
        <span>
          Total debit <b className="tabular-nums">{npr(data.totalDebit)}</b>
        </span>
        <span>
          Total credit <b className="tabular-nums">{npr(data.totalCredit)}</b>
        </span>
      </div>
    </div>
  );
}

function Ledger({ from, to, onFrom, onTo }: { from: string; to: string; onFrom: (v: string) => void; onTo: (v: string) => void }) {
  const [accountId, setAccountId] = useState("");
  const accounts = useSWR("rep-accounts", () => api.listAccounts());
  const { data, error, mutate } = useSWR(accountId ? ["rep-ledger", accountId, from, to] : null, () =>
    api.getAccountLedger(accountId, from, to),
  );
  return (
    <div>
      <Field label="Account" className="no-print mb-4 max-w-sm" hint="Pick the account whose entries you want to see.">
        <NativeSelect
          className="h-10 w-full"
          placeholder="Choose an account…"
          value={accountId}
          onChange={setAccountId}
          options={(accounts.data ?? []).map((a) => ({ value: a.id, label: `${a.code} — ${a.name}` }))}
        />
      </Field>
      <PeriodBar from={from} to={to} onFrom={onFrom} onTo={onTo} />
      {!accountId ? (
        <p className="text-muted-foreground rounded-lg border border-dashed p-8 text-center text-sm">Choose an account above to see its ledger.</p>
      ) : !data ? (
        <Loading error={error} retry={() => mutate()} />
      ) : (
        <div className="space-y-3">
          <p className="text-sm">
            {data.account.code} — <b>{data.account.name}</b> · Opening balance <b className="tabular-nums">{npr(data.opening)}</b>
          </p>
          <DataTable
            rows={data.lines}
            empty="No entries in this period."
            columns={[
              { key: "date", header: "Date", render: (r) => <span>{shortDate(r.date)}<span className="text-muted-foreground block text-xs">{fmtBs(r.date.slice(0, 10))}</span></span> },
              { key: "entry", header: "Voucher", render: (r) => r.entryNumber ?? "—" },
              { key: "memo", header: "Particulars", primary: true, render: (r) => r.description || r.memo },
              { key: "debit", header: "Debit", align: "right", render: (r) => (r.debit ? npr(r.debit) : "") },
              { key: "credit", header: "Credit", align: "right", render: (r) => (r.credit ? npr(r.credit) : "") },
              { key: "balance", header: "Balance", align: "right", render: (r) => npr(r.runningBalance) },
            ]}
          />
          <p className="text-right text-sm">
            Closing balance <b className="tabular-nums">{npr(data.closing)}</b>
          </p>
        </div>
      )}
    </div>
  );
}

function Vat({ from, to }: { from: string; to: string }) {
  const { data, error, mutate } = useSWR(["rep-vat", from, to], () => api.getVatReport(from, to));
  if (!data) return <Loading error={error} retry={() => mutate()} />;
  const registerColumns = [
    { key: "date", header: "Date", render: (r: { date: string }) => shortDate(r.date) },
    { key: "entry", header: "Voucher", render: (r: { entryNumber: string | null }) => r.entryNumber ?? "—" },
    { key: "memo", header: "Particulars", primary: true, render: (r: { memo: string }) => r.memo },
    { key: "taxable", header: "Taxable value", align: "right" as const, render: (r: { taxable: number }) => npr(r.taxable) },
    { key: "vat", header: "VAT", align: "right" as const, render: (r: { vat: number }) => npr(r.vat) },
  ];
  return (
    <div className="space-y-5">
      <p className="text-muted-foreground text-sm">
        Worked out from the journal: VAT charged is credited to <b>2300 VAT Payable</b>, VAT paid is debited to <b>1200 VAT Receivable</b>.
        Income booked without a VAT line (such as tuition fees) counts as VAT-exempt.
      </p>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Figure label="VAT-exempt income" value={`Rs ${npr(data.exemptSales)}`} />
        <Figure label="Taxable sales" value={`Rs ${npr(data.taxableSales)}`} />
        <Figure label="Output VAT (charged)" value={`Rs ${npr(data.outputVat)}`} />
        <Figure label="Taxable purchases" value={`Rs ${npr(data.taxablePurchases)}`} />
        <Figure label="Input VAT (paid)" value={`Rs ${npr(data.inputVat)}`} />
        <Figure
          strong
          label={data.netVatPayable >= 0 ? "VAT payable to IRD" : "VAT credit carried forward"}
          value={`Rs ${npr(Math.abs(data.netVatPayable))}`}
        />
      </div>
      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Sales register</h3>
        <DataTable rows={data.sales} empty="No VAT charged in this period." columns={registerColumns} />
      </section>
      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Purchase register</h3>
        <DataTable rows={data.purchases} empty="No VAT paid in this period." columns={registerColumns} />
      </section>
    </div>
  );
}

export default function FinancialReportsPage() {
  const [tab, setTab] = useState<Tab>("pl");
  const today = todayLocalDateString();
  // Default period: the current Nepali fiscal year, from 1 Shrawan.
  const [from, setFrom] = useState(() => fiscalYear(today).from);
  const [to, setTo] = useState(today);

  return (
    <div className="max-w-6xl space-y-6">
      <PageHeader
        title="Financial reports"
        sub="Profit & loss, balance sheet, trial balance, ledger and VAT — the period starts at the current Nepali fiscal year (1 Shrawan)."
      />
      <TabBar
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "pl", label: "Profit & Loss" },
          { id: "bs", label: "Balance Sheet" },
          { id: "tb", label: "Trial Balance" },
          { id: "ledger", label: "Ledger" },
          { id: "vat", label: "VAT" },
        ]}
      />
      <Card>
        <CardContent className="pt-4">
          {tab === "pl" ? (
            <>
              <PeriodBar from={from} to={to} onFrom={setFrom} onTo={setTo} />
              <ProfitLoss from={from} to={to} />
            </>
          ) : null}
          {tab === "bs" ? (
            <>
              <PeriodBar to={to} onTo={setTo} asOf />
              <BalanceSheet asOf={to} />
            </>
          ) : null}
          {tab === "tb" ? (
            <>
              <PeriodBar to={to} onTo={setTo} asOf />
              <TrialBalance asOf={to} />
            </>
          ) : null}
          {tab === "ledger" ? <Ledger from={from} to={to} onFrom={setFrom} onTo={setTo} /> : null}
          {tab === "vat" ? (
            <>
              <PeriodBar from={from} to={to} onFrom={setFrom} onTo={setTo} />
              <Vat from={from} to={to} />
            </>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
