import NepaliDate from "nepali-date-converter";
import { toLocalDateString } from "@/lib/local-date";

// Bikram Sambat helpers. Everything the app stores stays an AD ISO date
// (yyyy-mm-dd); BS is only for picking periods and for display. Same
// approach as the VetSupply/Sawmill apps' bs.ts.
export const BS_MONTHS = [
  "Baisakh",
  "Jestha",
  "Asar",
  "Shrawan",
  "Bhadra",
  "Asoj",
  "Kartik",
  "Mangsir",
  "Poush",
  "Magh",
  "Falgun",
  "Chaitra",
];

export interface Bs {
  y: number;
  m: number; // 1-12
  d: number;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function toBs(iso: string): Bs | null {
  const datePart = iso.slice(0, 10);
  if (!ISO.test(datePart)) return null;
  const [y, m, d] = datePart.split("-").map(Number);
  try {
    const n = new NepaliDate(new Date(y, m - 1, d));
    return { y: n.getYear(), m: n.getMonth() + 1, d: n.getDate() };
  } catch {
    return null;
  }
}

export function bsToAd(y: number, m: number, d: number): string {
  return toLocalDateString(new NepaliDate(y, m - 1, d).toJsDate());
}

export function daysInBsMonth(y: number, m: number): number {
  const start = new NepaliDate(y, m - 1, 1).toJsDate();
  const next = m === 12 ? new NepaliDate(y + 1, 0, 1).toJsDate() : new NepaliDate(y, m, 1).toJsDate();
  return Math.round((next.getTime() - start.getTime()) / 86400000);
}

export const todayBs = () => toBs(toLocalDateString(new Date()))!;

// "16 Asoj 2083"
export function fmtBs(iso: string): string {
  const b = toBs(iso);
  return b ? `${b.d} ${BS_MONTHS[b.m - 1]} ${b.y}` : iso;
}

// [from, to] in AD for a whole BS month.
export function bsMonthRange(y: number, m: number): [string, string] {
  return [bsToAd(y, m, 1), bsToAd(y, m, daysInBsMonth(y, m))];
}

// Nepal's fiscal year runs 1 Shrawan – end of Asar; label like "2083/84".
export function fiscalYear(iso: string): { from: string; to: string; label: string } {
  const b = toBs(iso)!;
  const start = b.m >= 4 ? b.y : b.y - 1;
  return {
    from: bsToAd(start, 4, 1),
    to: bsToAd(start + 1, 3, daysInBsMonth(start + 1, 3)),
    label: `${start}/${String(start + 1).slice(2)}`,
  };
}
