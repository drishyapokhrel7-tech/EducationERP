import {
  BarChart3,
  BedDouble,
  BookOpen,
  Calculator,
  Building2,
  Camera,
  CalendarCheck,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  CreditCard,
  FileQuestion,
  FileSpreadsheet,
  Fingerprint,
  GraduationCap,
  ScrollText,
  LayoutDashboard,
  Banknote,
  CalendarOff,
  LayoutPanelTop,
  Library,
  PackageSearch,
  MessageSquare,
  FileBadge,
  Award,
  ListChecks,
  Network,
  NotebookText,
  Repeat,
  RefreshCw,
  Shield,
  ShieldAlert,
  HeartPulse,
  Bus,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

// Groups mirror the platform's own domain boundaries (roughly this
// project's phase breakdown) rather than an arbitrary A-Z split —
// each group is a set of modules the same kind of staff member
// actually works across day to day.
export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Organization",
    items: [
      { href: "/dashboard/institutions", label: "Institutions", icon: Building2 },
      { href: "/dashboard/org-structure", label: "Org structure", icon: Network },
    ],
  },
  {
    label: "People",
    items: [
      { href: "/dashboard/staff", label: "Staff", icon: Users },
      { href: "/dashboard/students", label: "Students", icon: GraduationCap },
      { href: "/dashboard/students/promotion", label: "Promotion", icon: ListChecks },
      { href: "/dashboard/discipline", label: "Discipline", icon: ShieldAlert },
      { href: "/dashboard/health", label: "Health Records", icon: HeartPulse },
      { href: "/dashboard/admissions", label: "Admissions", icon: ClipboardList },
    ],
  },
  {
    label: "HR & Payroll",
    items: [
      { href: "/dashboard/leave", label: "Leave", icon: CalendarOff },
      { href: "/dashboard/payroll", label: "Payroll", icon: Banknote },
    ],
  },
  {
    label: "Teaching & Learning",
    items: [
      { href: "/dashboard/academics", label: "Academics", icon: BookOpen },
      { href: "/dashboard/syllabus", label: "Syllabus", icon: NotebookText },
      { href: "/dashboard/timetable", label: "Timetable", icon: CalendarClock },
      { href: "/dashboard/attendance", label: "Attendance", icon: CalendarCheck },
      { href: "/dashboard/substitutes", label: "Substitute Teachers", icon: Repeat },
      { href: "/dashboard/my-classes-today", label: "My Classes Today", icon: CheckCircle2 },
    ],
  },
  {
    label: "Assessment",
    items: [
      { href: "/dashboard/assignments", label: "Assignments", icon: ClipboardCheck },
      { href: "/dashboard/knowledge-checks", label: "Knowledge Checks", icon: ListChecks },
      { href: "/dashboard/exam-setup", label: "Exam Catalog", icon: FileQuestion },
      { href: "/dashboard/exams", label: "Exams", icon: ScrollText },
      { href: "/dashboard/learning-dashboards", label: "Learning Dashboards", icon: LayoutPanelTop },
    ],
  },
  {
    label: "Finance",
    items: [
      { href: "/dashboard/finance", label: "Finance", icon: Wallet },
      { href: "/dashboard/accounting", label: "Accounting", icon: Calculator },
      { href: "/dashboard/financial-reports", label: "Financial Reports", icon: FileSpreadsheet },
    ],
  },
  {
    label: "Operations",
    items: [
      { href: "/dashboard/transport", label: "Transport", icon: Bus },
      { href: "/dashboard/hostel", label: "Hostel", icon: BedDouble },
      { href: "/dashboard/library", label: "Library", icon: Library },
      { href: "/dashboard/inventory", label: "Inventory", icon: PackageSearch },
      { href: "/dashboard/communication", label: "Communication", icon: MessageSquare },
      { href: "/dashboard/documents", label: "Documents", icon: FileBadge },
    ],
  },
  {
    label: "Security",
    items: [
      { href: "/dashboard/biometric-policy", label: "Biometric", icon: Fingerprint },
      { href: "/dashboard/cameras", label: "Cameras", icon: Camera },
    ],
  },
  // Split out of "Organization" — Org structure is set up once, early;
  // Roles & Permissions is managed on an ongoing basis, not part of
  // that same initial setup step, so the two didn't belong in one
  // group together (UX audit finding).
  {
    label: "Administration",
    items: [
      { href: "/dashboard/roles-permissions", label: "Roles & Permissions", icon: Shield },
      { href: "/dashboard/data-sync", label: "Data Sync", icon: RefreshCw },
      { href: "/dashboard/billing", label: "Billing", icon: CreditCard },
    ],
  },
  {
    label: "Alumni & Career",
    items: [{ href: "/dashboard/alumni", label: "Alumni", icon: Award }],
  },
  {
    label: "Insights",
    // "Highlights" used to live here as its own page — its stats,
    // charts, and recent-activity feed are now the home dashboard
    // itself (/dashboard, top of the sidebar) rather than a separate
    // Insights link.
    items: [{ href: "/dashboard/analytics", label: "Analytics & Reports", icon: BarChart3 }],
  },
];

export function isActivePath(pathname: string | null, href: string): boolean {
  return href === "/dashboard" ? pathname === href : pathname === href || !!pathname?.startsWith(`${href}/`);
}

// The nav item (and its group) a page belongs to — the longest matching
// href wins, so /dashboard/students/promotion resolves to "Promotion",
// not "Students". Drives the header's page title and breadcrumb.
export function findNavItem(pathname: string | null): { item: NavItem; group: NavGroup } | null {
  let best: { item: NavItem; group: NavGroup } | null = null;
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      if (isActivePath(pathname, item.href) && (!best || item.href.length > best.item.href.length)) {
        best = { item, group };
      }
    }
  }
  return best;
}

export const HOME_ITEM: NavItem = { href: "/dashboard", label: "Overview", icon: LayoutDashboard };
