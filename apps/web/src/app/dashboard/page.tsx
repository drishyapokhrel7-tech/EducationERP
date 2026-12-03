"use client";

import Link from "next/link";
import useSWR from "swr";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Activity,
  ArrowRight,
  Banknote,
  BarChart3,
  BookOpenCheck,
  Building2,
  CalendarCheck,
  CalendarDays,
  ClipboardList,
  GraduationCap,
  MessageSquare,
  UserPlus,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { StatCard } from "@/components/ui/stat-card";
import { OnboardingChecklist, type OnboardingStep } from "@/components/dashboard/onboarding-checklist";
import { api } from "@/lib/api";
import { formatRelativeTime } from "@/lib/relative-time";
import { useAuth } from "@/lib/auth-context";
import { fmtBs } from "@/lib/bs";
import { toLocalDateString } from "@/lib/local-date";

// The theme's own --chart-1..5 tokens (globals.css) — defined for both
// light and dark but never actually used by any component until the
// charts on this page, referenced directly as CSS vars (not hardcoded
// hex) so a chart's colors follow the same theme switch as everything
// else, light or dark.
const CHART_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
];

const NPR = new Intl.NumberFormat("en-NP", { style: "currency", currency: "NPR", maximumFractionDigits: 0 });

// Recharts' own tooltip/legend/axis styling, pointed at the theme
// tokens so charts follow light/dark like the rest of the page.
const TOOLTIP_STYLE = {
  background: "var(--popover)",
  color: "var(--popover-foreground)",
  border: "1px solid var(--border)",
  borderRadius: 10,
  fontSize: 13,
  boxShadow: "0 8px 24px rgb(0 0 0 / 0.08)",
};
const LEGEND_STYLE = { fontSize: 12 };
const AXIS_TICK = { fontSize: 12, fill: "var(--muted-foreground)" };

// Each action gets its own color so the row can be scanned by color
// as well as by label.
const QUICK_ACTIONS = [
  { href: "/dashboard/students#students", label: "Add student", icon: GraduationCap, tone: "bg-chart-1/12 text-chart-1" },
  { href: "/dashboard/staff#employees", label: "Add employee", icon: UserPlus, tone: "bg-chart-2/12 text-chart-2" },
  { href: "/dashboard/attendance", label: "Take attendance", icon: CalendarCheck, tone: "bg-chart-3/12 text-chart-3" },
  { href: "/dashboard/finance", label: "Record payment", icon: Banknote, tone: "bg-chart-4/15 text-chart-4" },
  { href: "/dashboard/communication", label: "Send message", icon: MessageSquare, tone: "bg-chart-5/12 text-chart-5" },
  { href: "/dashboard/admissions", label: "New admission", icon: ClipboardList, tone: "bg-primary/10 text-primary" },
] as const;

function greeting(now: Date): string {
  const h = now.getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

function HeroFigure({ label, value }: { label: string; value: string | number | undefined }) {
  return (
    <div className="rounded-xl bg-white/12 px-3 py-3 backdrop-blur-sm ring-1 ring-white/15 sm:px-4">
      <p className="text-xl font-semibold tracking-tight sm:text-2xl">{value ?? "—"}</p>
      <p className="text-xs text-white/70">{label}</p>
    </div>
  );
}

function SkeletonRows({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3">
          <div className="bg-muted size-8 shrink-0 animate-pulse rounded-full" />
          <div className="bg-muted h-3 flex-1 animate-pulse rounded" style={{ maxWidth: `${85 - i * 9}%` }} />
        </div>
      ))}
    </div>
  );
}

function EmptyState({ icon: Icon, text }: { icon: LucideIcon; text: string }) {
  return (
    <div className="flex flex-col items-center gap-2 py-8 text-center">
      <span className="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-full">
        <Icon className="size-5" />
      </span>
      <p className="text-muted-foreground max-w-xs text-sm">{text}</p>
    </div>
  );
}

function RetryLine({ onRetry }: { onRetry: () => void }) {
  return (
    <p className="text-destructive text-sm">
      Couldn&apos;t load —{" "}
      <button type="button" onClick={onRetry} className="underline underline-offset-2">
        retry
      </button>
    </p>
  );
}

// The library circulation actions (see library.service.ts) stash a
// human-readable title/borrower in `metadata` specifically so this
// feed can show a real sentence instead of the generic fallback below
// — extend this per action as other modules start writing audit logs
// with their own metadata shapes.
function activityDescription(entry: { action: string; resource: string; metadata: unknown }): string {
  const meta = (entry.metadata ?? {}) as Record<string, unknown>;
  const bookTitle = typeof meta.bookTitle === "string" ? meta.bookTitle : null;
  const borrowerName = typeof meta.borrowerName === "string" ? meta.borrowerName : "a borrower";

  if (entry.action === "library_book.issued" && bookTitle) {
    return `issued "${bookTitle}" to ${borrowerName}`;
  }
  if (entry.action === "library_book.returned" && bookTitle) {
    const daysLate = typeof meta.daysLate === "number" ? meta.daysLate : 0;
    const lateNote = daysLate > 0 ? ` (${daysLate} day${daysLate === 1 ? "" : "s"} late)` : "";
    return `returned "${bookTitle}" from ${borrowerName}${lateNote}`;
  }
  return `${entry.action.toLowerCase()} ${entry.resource.replace(/_/g, " ")}`;
}

function ChartCard({
  title,
  description,
  className,
  loading,
  error,
  onRetry,
  empty,
  children,
}: {
  title: string;
  description?: string;
  className?: string;
  loading: boolean;
  error?: boolean;
  onRetry?: () => void;
  empty: boolean;
  children: React.ReactNode;
}) {
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent>
        {error && onRetry ? (
          <RetryLine onRetry={onRetry} />
        ) : loading ? (
          <div className="bg-muted/60 h-64 animate-pulse rounded-lg" aria-label="Loading" />
        ) : empty ? (
          <EmptyState icon={BarChart3} text="No data yet — this chart fills in as records are added." />
        ) : (
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              {children as never}
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// The home dashboard — the very first thing landed on, top of the
// sidebar. Used to be an Institution/Campus setup form with four bare
// stat cards bolted on (that setup form now lives at
// /dashboard/institutions); this used to also be split across a
// separate "/dashboard/overview" page ("Highlights") tucked under
// Insights — its stats/charts/activity feed are folded in here
// instead, since a home dashboard is exactly what that page already
// was.
export default function DashboardPage() {
  const { user } = useAuth();
  const organizationQuery = useSWR("organization", () => api.getOwnOrganization());
  const organization = organizationQuery.data;
  const campusesQuery = useSWR("campuses", () => api.listCampuses());
  const campuses = campusesQuery.data ?? [];
  const applicationsQuery = useSWR("admission-applications", () => api.listAdmissionApplications());
  const applications = applicationsQuery.data ?? [];

  const operational = useSWR("analytics-operational", () => api.getOperationalAnalytics());
  const enrollment = useSWR("analytics-enrollment", () => api.getEnrollmentAnalytics());
  const academic = useSWR("analytics-academic", () => api.getAcademicAnalytics());
  const financial = useSWR("analytics-financial", () => api.getFinancialAnalytics());
  const activity = useSWR("recent-audit-logs", () => api.listAuditLogs({ limit: 10 }));

  // Getting-started checklist (UX audit finding) — driven entirely by
  // real counts, same SWR keys the pages that actually own each of
  // these already use, so a session that's visited them dedupes
  // instead of double-fetching. Every one of these lists is a small,
  // org-scoped catalog table (already fetched unbounded elsewhere in
  // this app) except students/employees/enrollments, which read their
  // own `.total` from the paginated list endpoints instead.
  //
  // Deliberately reading the raw (non-defaulted) `.data` here, not
  // `data = []` — this is the exact "still loading" vs "genuinely
  // empty" distinction the audit itself flagged for EntityCard (#06).
  // With this many requests firing in parallel on every dashboard
  // load, some are still in flight for a moment; defaulting straight
  // to `[]` would count an unloaded step as "not done," which would
  // even flash this whole card into view on an org that's actually
  // fully set up, right before the last request resolves and it
  // disappears.
  const studentsQuery = useSWR("students-count", () => api.listStudents({ pageSize: 1 }));
  const studentsPage = studentsQuery.data;
  const employeesQuery = useSWR("employees-count", () => api.listEmployees({ pageSize: 1 }));
  const employeesPage = employeesQuery.data;
  const facultiesQuery = useSWR("faculties", () => api.listFaculties());
  const departmentsQuery = useSWR("departments", () => api.listDepartments());
  const programsQuery = useSWR("programs", () => api.listPrograms());
  const academicYearsQuery = useSWR("academic-years", () => api.listAcademicYears());
  const semestersQuery = useSWR("semesters", () => api.listSemesters());
  const sectionsQuery = useSWR("sections", () => api.listSections());
  const staffTypesQuery = useSWR("staff-types", () => api.listStaffTypes());
  const designationsQuery = useSWR("designations", () => api.listDesignations());
  const enrollmentsQuery = useSWR("enrollments-count", () => api.listAllEnrollments({ pageSize: 1 }));
  const feeCategoriesQuery = useSWR("fee-categories", () => api.listFeeCategories());
  const feeStructuresQuery = useSWR("fee-structures", () => api.listFeeStructures());
  // "Your first week" — usage nudges shown only once the setup
  // checklist above is fully done (see OnboardingChecklist). Same
  // cache-key-reuse principle as the setup steps: the first two reuse
  // the Attendance/Communication pages' own SWR keys, so a session
  // that's visited either dedupes instead of double-fetching. The
  // third is a genuinely new read — the audit-log signal
  // AnalyticsController now writes on every report export.
  const attendanceSessionsQuery = useSWR("attendance-sessions", () => api.listAttendanceSessions());
  const messagesQuery = useSWR("messages", () => api.listMessages());
  const reportExportsQuery = useSWR("audit-logs-analytics-export", () =>
    api.listAuditLogs({ resource: "analytics", action: "analytics.report_exported", limit: 1 }),
  );

  const onboardingDataLoaded = [
    campusesQuery.data,
    studentsPage,
    employeesPage,
    facultiesQuery.data,
    departmentsQuery.data,
    programsQuery.data,
    academicYearsQuery.data,
    semestersQuery.data,
    sectionsQuery.data,
    staffTypesQuery.data,
    designationsQuery.data,
    enrollmentsQuery.data,
    feeCategoriesQuery.data,
    feeStructuresQuery.data,
    attendanceSessionsQuery.data,
    messagesQuery.data,
    reportExportsQuery.data,
  ].every((d) => d !== undefined);

  const onboardingSteps: OnboardingStep[] = [
    { label: "Institution", done: campuses.length > 0, href: "/dashboard/institutions" },
    { label: "Faculty", done: (facultiesQuery.data ?? []).length > 0, href: "/dashboard/org-structure#faculties" },
    {
      label: "Department",
      done: (departmentsQuery.data ?? []).length > 0,
      href: "/dashboard/org-structure#departments",
    },
    { label: "Program", done: (programsQuery.data ?? []).length > 0, href: "/dashboard/org-structure#programs" },
    {
      label: "Academic year",
      done: (academicYearsQuery.data ?? []).length > 0,
      href: "/dashboard/org-structure#academic-years",
    },
    { label: "Semester", done: (semestersQuery.data ?? []).length > 0, href: "/dashboard/org-structure#semesters" },
    { label: "Section", done: (sectionsQuery.data ?? []).length > 0, href: "/dashboard/org-structure#sections" },
    { label: "Staff type", done: (staffTypesQuery.data ?? []).length > 0, href: "/dashboard/staff#staff-types" },
    {
      label: "Designation",
      done: (designationsQuery.data ?? []).length > 0,
      href: "/dashboard/staff#designations",
    },
    { label: "Employee", done: (employeesPage?.total ?? 0) > 0, href: "/dashboard/staff#employees" },
    { label: "Student", done: (studentsPage?.total ?? 0) > 0, href: "/dashboard/students#students" },
    {
      label: "Enrollment",
      done: (enrollmentsQuery.data?.total ?? 0) > 0,
      href: "/dashboard/students#enrollment",
    },
    {
      label: "Fee category",
      done: (feeCategoriesQuery.data ?? []).length > 0,
      href: "/dashboard/finance#fee-categories",
    },
    {
      label: "Fee structure",
      done: (feeStructuresQuery.data ?? []).length > 0,
      href: "/dashboard/finance#fee-structures",
    },
  ];
  const firstWeekSteps: OnboardingStep[] = [
    { label: "Take attendance once", done: (attendanceSessionsQuery.data ?? []).length > 0, href: "/dashboard/attendance" },
    { label: "Send one message", done: (messagesQuery.data ?? []).length > 0, href: "/dashboard/communication" },
    { label: "Run one report", done: (reportExportsQuery.data ?? []).length > 0, href: "/dashboard/analytics" },
  ];

  const firstName = user?.firstName ?? "";
  const today = new Date();
  const adDate = today.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const bsDate = fmtBs(toLocalDateString(today));
  const collectedPct =
    financial.data && financial.data.totalInvoiced > 0
      ? Math.min(100, Math.round((financial.data.totalCollected / financial.data.totalInvoiced) * 100))
      : null;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      {/* Welcome banner — who, where and when, before any numbers. */}
      <section className="animate-fade-up relative overflow-hidden rounded-2xl bg-gradient-to-br from-[oklch(0.36_0.15_262)] via-[oklch(0.42_0.17_268)] to-[oklch(0.48_0.17_300)] p-6 text-white shadow-lg md:p-8">
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.08]"
          style={{
            backgroundImage:
              "linear-gradient(white 1px, transparent 1px), linear-gradient(90deg, white 1px, transparent 1px)",
            backgroundSize: "36px 36px",
          }}
          aria-hidden="true"
        />
        <div className="pointer-events-none absolute -top-20 -right-16 size-72 rounded-full bg-white/10 blur-3xl" aria-hidden="true" />
        <div className="relative flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <div className="space-y-2">
            <p className="inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1 text-xs font-medium backdrop-blur">
              <CalendarDays className="size-3.5" />
              {adDate} · {bsDate} BS
            </p>
            <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">
              {greeting(today)}
              {firstName ? `, ${firstName}` : ""} 👋
            </h1>
            <p className="max-w-xl text-sm text-white/75">
              {organization ? (
                <>
                  Here&apos;s what&apos;s happening at <span className="font-medium text-white">{organization.name}</span>{" "}
                  today. Your data is private to your institution.
                </>
              ) : organizationQuery.error ? (
                <button type="button" onClick={() => organizationQuery.mutate()} className="underline underline-offset-2">
                  Couldn&apos;t load your organization — retry
                </button>
              ) : (
                "Loading your organization…"
              )}
            </p>
          </div>
          <div className="grid grid-cols-3 gap-2 sm:gap-3 lg:min-w-[420px]">
            <HeroFigure label="Students" value={operational.data?.activeStudents} />
            <HeroFigure label="Staff" value={operational.data?.activeStaff} />
            <HeroFigure
              label="Fees collected"
              value={collectedPct === null ? undefined : `${collectedPct}%`}
            />
          </div>
        </div>
      </section>

      <section aria-labelledby="quick-actions" className="animate-fade-up space-y-3 [animation-delay:60ms]">
        <h2 id="quick-actions" className="text-muted-foreground text-xs font-semibold tracking-wider uppercase">
          Quick actions
        </h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {QUICK_ACTIONS.map((action) => (
            <Link
              key={action.href}
              href={action.href}
              className="group border-border/60 bg-card hover:border-primary/30 flex items-center gap-3 rounded-xl border p-3 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md"
            >
              <span
                className={`flex size-10 shrink-0 items-center justify-center rounded-xl transition-transform group-hover:scale-105 ${action.tone}`}
              >
                <action.icon className="size-5" />
              </span>
              <span className="text-sm leading-tight font-medium">{action.label}</span>
            </Link>
          ))}
        </div>
      </section>

      <section aria-label="Key figures" className="animate-fade-up grid grid-cols-2 gap-3 [animation-delay:120ms] sm:grid-cols-3 lg:grid-cols-6">
        <StatCard
          label={campuses.length === 1 ? "Institution" : "Institutions"}
          value={campuses.length}
          icon={<Building2 className="size-5" />}
          tone="primary"
          href="/dashboard/institutions"
          error={!!campusesQuery.error}
          onRetry={() => campusesQuery.mutate()}
        />
        <StatCard
          label="Active students"
          value={operational.data?.activeStudents ?? "—"}
          icon={<GraduationCap className="size-5" />}
          tone="blue"
          href="/dashboard/students"
          error={!!operational.error}
          onRetry={() => operational.mutate()}
        />
        <StatCard
          label="Active staff"
          value={operational.data?.activeStaff ?? "—"}
          icon={<Users className="size-5" />}
          tone="teal"
          href="/dashboard/staff"
          error={!!operational.error}
          onRetry={() => operational.mutate()}
        />
        <StatCard
          label="Active enrollments"
          value={operational.data?.activeEnrollments ?? "—"}
          icon={<BookOpenCheck className="size-5" />}
          tone="green"
          href="/dashboard/students#enrollment"
          error={!!operational.error}
          onRetry={() => operational.mutate()}
        />
        <StatCard
          label="Outstanding fees"
          value={operational.data ? NPR.format(operational.data.outstandingAmount) : "—"}
          icon={<Banknote className="size-5" />}
          tone="amber"
          href="/dashboard/finance"
          error={!!operational.error}
          onRetry={() => operational.mutate()}
        />
        <StatCard
          label="Admissions"
          value={applications.length}
          icon={<ClipboardList className="size-5" />}
          tone="pink"
          href="/dashboard/admissions"
          error={!!applicationsQuery.error}
          onRetry={() => applicationsQuery.mutate()}
        />
      </section>

      {onboardingDataLoaded ? (
        <OnboardingChecklist steps={onboardingSteps} firstWeekSteps={firstWeekSteps} />
      ) : null}

      <div className="grid gap-4 lg:grid-cols-3">
        {/* Whatever just happened anywhere in the system — a book issued
            in Library, an admission recorded, a payment taken — surfaces
            here first, ahead of any one module's own chart. Sorted purely
            by recency (the API already orders by createdAt desc), not by
            which module it came from. */}
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Activity className="text-primary size-4" />
              Recent activity
            </CardTitle>
            <CardDescription>The latest changes across every module.</CardDescription>
          </CardHeader>
          <CardContent>
            {activity.error && !activity.data ? (
              <RetryLine onRetry={() => activity.mutate()} />
            ) : !activity.data ? (
              <SkeletonRows />
            ) : activity.data.length === 0 ? (
              <EmptyState icon={Activity} text="No activity recorded yet. Actions you take will show up here." />
            ) : (
              <ol className="relative space-y-1">
                {activity.data.map((entry) => {
                  const who = entry.user ? `${entry.user.firstName} ${entry.user.lastName}` : "System";
                  const initials = entry.user
                    ? `${entry.user.firstName[0] ?? ""}${entry.user.lastName[0] ?? ""}`.toUpperCase()
                    : "⚙";
                  return (
                    <li key={entry.id} className="hover:bg-muted/60 flex items-center gap-3 rounded-lg px-2 py-2 text-sm">
                      <span className="bg-primary/10 text-primary flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold">
                        {initials}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="font-medium">{who}</span>{" "}
                        <span className="text-muted-foreground">{activityDescription(entry)}</span>
                      </span>
                      <span className="text-muted-foreground shrink-0 text-xs">{formatRelativeTime(entry.createdAt)}</span>
                    </li>
                  );
                })}
              </ol>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Wallet className="text-primary size-4" />
              Fee collections
            </CardTitle>
            <CardDescription>All invoices to date.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {financial.error && !financial.data ? (
              <RetryLine onRetry={() => financial.mutate()} />
            ) : !financial.data ? (
              <SkeletonRows rows={3} />
            ) : (
              <>
                <div className="space-y-2">
                  <div className="flex items-baseline justify-between">
                    <span className="text-2xl font-semibold tracking-tight">{NPR.format(financial.data.totalCollected)}</span>
                    <span className="text-muted-foreground text-xs">
                      of {NPR.format(financial.data.totalInvoiced)}
                    </span>
                  </div>
                  <div
                    className="bg-muted h-2.5 overflow-hidden rounded-full"
                    role="progressbar"
                    aria-valuenow={collectedPct ?? 0}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label="Share of invoiced fees collected"
                  >
                    <div
                      className="bg-chart-3 h-full rounded-full transition-[width] duration-700"
                      style={{ width: `${collectedPct ?? 0}%` }}
                    />
                  </div>
                  <p className="text-muted-foreground text-xs">
                    {collectedPct === null ? "Nothing invoiced yet." : `${collectedPct}% collected`}
                  </p>
                </div>
                <dl className="grid grid-cols-2 gap-3 text-sm">
                  <div className="bg-muted/60 rounded-lg p-3">
                    <dt className="text-muted-foreground text-xs">Outstanding</dt>
                    <dd className="text-warning font-semibold">{NPR.format(financial.data.totalOutstanding)}</dd>
                  </div>
                  <div className="bg-muted/60 rounded-lg p-3">
                    <dt className="text-muted-foreground text-xs">Discounts</dt>
                    <dd className="font-semibold">{NPR.format(financial.data.totalDiscounted)}</dd>
                  </div>
                </dl>
                {financial.data.collectionsByMethod.length === 0 ? (
                  <p className="text-muted-foreground text-sm">No payments recorded yet.</p>
                ) : (
                  <div className="h-44">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={financial.data.collectionsByMethod}
                          dataKey="amount"
                          nameKey="method"
                          cx="50%"
                          cy="50%"
                          startAngle={0}
                          endAngle={360}
                          innerRadius={42}
                          outerRadius={68}
                          paddingAngle={2}
                          stroke="none"
                        >
                          {financial.data.collectionsByMethod.map((_, i) => (
                            <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                          ))}
                        </Pie>
                        <Legend iconType="circle" wrapperStyle={LEGEND_STYLE} />
                        <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(value) => NPR.format(Number(value))} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                )}
                <Link href="/dashboard/finance" className="text-primary inline-flex items-center gap-1 text-sm font-medium hover:underline">
                  Open Finance <ArrowRight className="size-3.5" />
                </Link>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <ChartCard
          title="Admissions funnel"
          description="Applications by status"
          loading={!enrollment.data}
          error={!!enrollment.error && !enrollment.data}
          onRetry={() => enrollment.mutate()}
          empty={(enrollment.data?.admissionsFunnel.length ?? 0) === 0}
        >
          <PieChart>
            <Pie
              data={enrollment.data?.admissionsFunnel ?? []}
              dataKey="count"
              nameKey="status"
              cx="50%"
              cy="50%"
              startAngle={0}
              endAngle={360}
              innerRadius={55}
              outerRadius={88}
              paddingAngle={2}
              stroke="none"
            >
              {(enrollment.data?.admissionsFunnel ?? []).map((_, i) => (
                <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
              ))}
            </Pie>
            <Legend iconType="circle" wrapperStyle={LEGEND_STYLE} />
            <Tooltip contentStyle={TOOLTIP_STYLE} />
          </PieChart>
        </ChartCard>

        <ChartCard
          title="Enrollment trend"
          description="Enrollments per academic year"
          loading={!enrollment.data}
          error={!!enrollment.error && !enrollment.data}
          onRetry={() => enrollment.mutate()}
          empty={(enrollment.data?.enrollmentTrend.length ?? 0) === 0}
        >
          <BarChart data={enrollment.data?.enrollmentTrend ?? []}>
            <CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-border" />
            <XAxis dataKey="academicYear" tick={AXIS_TICK} axisLine={false} tickLine={false} />
            <YAxis allowDecimals={false} tick={AXIS_TICK} axisLine={false} tickLine={false} width={32} />
            <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ fill: "var(--muted)" }} />
            <Bar dataKey="count" name="Enrollments" fill="var(--chart-1)" radius={[6, 6, 0, 0]} maxBarSize={48} isAnimationActive={false} />
          </BarChart>
        </ChartCard>

        <ChartCard
          title="Enrollment by program"
          description="Active enrollments per program"
          className="md:col-span-2 xl:col-span-1"
          loading={!academic.data}
          error={!!academic.error && !academic.data}
          onRetry={() => academic.mutate()}
          empty={(academic.data?.enrollmentByProgram.length ?? 0) === 0}
        >
          <BarChart data={academic.data?.enrollmentByProgram ?? []} layout="vertical">
            <CartesianGrid horizontal={false} strokeDasharray="3 3" className="stroke-border" />
            <XAxis type="number" allowDecimals={false} tick={AXIS_TICK} axisLine={false} tickLine={false} />
            <YAxis dataKey="name" type="category" width={120} tick={AXIS_TICK} axisLine={false} tickLine={false} />
            <Tooltip contentStyle={TOOLTIP_STYLE} cursor={{ fill: "var(--muted)" }} />
            <Bar dataKey="count" name="Enrollments" fill="var(--chart-2)" radius={[0, 6, 6, 0]} maxBarSize={28} isAnimationActive={false} />
          </BarChart>
        </ChartCard>
      </div>
    </div>
  );
}
