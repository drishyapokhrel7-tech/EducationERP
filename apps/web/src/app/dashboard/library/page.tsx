"use client";

import { useState, type FormEvent } from "react";
import useSWR from "swr";
import { AlarmClock, ArrowRightLeft, Banknote, BookOpen, Bookmark, Plus, Tags } from "lucide-react";
import type {
  BookRecord,
  LibraryFineRecord,
  LibraryReservationRecord,
  LibraryTransactionRecord,
} from "@education-erp/api-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { StatCard } from "@/components/ui/stat-card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable } from "@/components/ui/data-table";
import { Field, FormErrors, formInputClass } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/modal";
import { PageHeader } from "@/components/ui/page-header";
import { TabBar } from "@/components/ui/tab-bar";
import { ListPager } from "@/components/dashboard/list-pager";
import {
  PersonPicker,
  studentToPersonOption,
  employeeToPersonOption,
  bookToPersonOption,
} from "@/components/person-picker";
import { CameraCapture } from "@/components/camera-capture";
import { submitAction, submitDelete } from "@/lib/submit-action";
import { api } from "@/lib/api";
import { BookFormModal } from "./book-form-modal";
import { CategoriesModal } from "./categories-modal";

type Tab = "books" | "circulation" | "fines" | "reservations" | "reports" | "settings";
type BorrowerType = "student" | "employee";
type PersonOptions = ReturnType<typeof studentToPersonOption>[];

function borrowerLabel(row: {
  student: { firstName: string; lastName: string } | null;
  employee: { firstName: string; lastName: string } | null;
}) {
  if (row.student) return `${row.student.firstName} ${row.student.lastName} (Student)`;
  if (row.employee) return `${row.employee.firstName} ${row.employee.lastName} (Staff)`;
  return "Unknown borrower";
}

const FINE_REASON: Record<string, string> = { LATE_RETURN: "Late return", LOST: "Lost", DAMAGED: "Damaged" };
const formatDate = (iso: string) => new Date(iso).toLocaleDateString();

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

// "Who is borrowing it?" — a Student / Staff toggle, then the matching
// searchable picker. A two-button toggle instead of a dropdown: it is
// one tap, and both choices are visible at a glance.
function BorrowerField({
  type,
  onTypeChange,
  studentId,
  employeeId,
  onStudentChange,
  onEmployeeChange,
  studentOptions,
  employeeOptions,
  error,
}: {
  type: BorrowerType;
  onTypeChange: (t: BorrowerType) => void;
  studentId: string;
  employeeId: string;
  onStudentChange: (id: string) => void;
  onEmployeeChange: (id: string) => void;
  studentOptions: PersonOptions;
  employeeOptions: PersonOptions;
  error?: string | false;
}) {
  return (
    <Field label="Who is borrowing it?" required error={error}>
      <div className="space-y-2">
        <div className="flex gap-2">
          {(["student", "employee"] as const).map((t) => (
            <Button
              key={t}
              type="button"
              variant={type === t ? "default" : "outline"}
              className="h-9 flex-1"
              onClick={() => onTypeChange(t)}
            >
              {t === "student" ? "Student" : "Staff member"}
            </Button>
          ))}
        </div>
        {type === "student" ? (
          <PersonPicker className="w-full" placeholder="Search for a student…" value={studentId} onChange={onStudentChange} options={studentOptions} />
        ) : (
          <PersonPicker className="w-full" placeholder="Search for a staff member…" value={employeeId} onChange={onEmployeeChange} options={employeeOptions} />
        )}
      </div>
    </Field>
  );
}

function FineModal({
  studentOptions,
  employeeOptions,
  onClose,
  onSaved,
}: {
  studentOptions: PersonOptions;
  employeeOptions: PersonOptions;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [type, setType] = useState<BorrowerType>("student");
  const [studentId, setStudentId] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [reason, setReason] = useState<"LOST" | "DAMAGED">("LOST");
  const [amount, setAmount] = useState("");
  const [submitted, setSubmitted] = useState(false);

  const personMissing = type === "student" ? !studentId : !employeeId;
  const amountBad = !(Number(amount) > 0);
  const errors = [personMissing && "Choose who the fine is for.", amountBad && "Enter an amount greater than zero."].filter(
    (e): e is string => !!e,
  );

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (errors.length) return;
    submitAction(
      () =>
        api.createLibraryFine({
          studentId: type === "student" ? studentId : undefined,
          employeeId: type === "employee" ? employeeId : undefined,
          reason,
          amount: Number(amount),
        }),
      () => {
        onSaved();
        onClose();
      },
      "Fine recorded",
    );
  }

  return (
    <Modal
      title="Record a fine"
      description="For a book that was lost or damaged. Late-return fines are added automatically."
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="outline" size="lg" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="fine-form" size="lg">
            Record fine
          </Button>
        </>
      }
    >
      <form id="fine-form" onSubmit={onSubmit} className="space-y-4" noValidate>
        {submitted ? <FormErrors errors={errors} /> : null}
        <BorrowerField
          type={type}
          onTypeChange={setType}
          studentId={studentId}
          employeeId={employeeId}
          onStudentChange={setStudentId}
          onEmployeeChange={setEmployeeId}
          studentOptions={studentOptions}
          employeeOptions={employeeOptions}
          error={submitted && personMissing && "Choose who the fine is for."}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="What happened?" required>
            <NativeSelect
              className="h-10 w-full"
              placeholder="Reason"
              value={reason}
              onChange={(v) => setReason(v as "LOST" | "DAMAGED")}
              options={[
                { value: "LOST", label: "Book was lost" },
                { value: "DAMAGED", label: "Book was damaged" },
              ]}
            />
          </Field>
          <Field label="Amount (NPR)" htmlFor="fine-amount" required error={submitted && amountBad && "Enter an amount greater than zero."}>
            <Input id="fine-amount" type="number" min={0} className={formInputClass} value={amount} aria-invalid={submitted && amountBad} onChange={(e) => setAmount(e.target.value)} />
          </Field>
        </div>
      </form>
    </Modal>
  );
}

function ReservationModal({
  bookOptions,
  studentOptions,
  employeeOptions,
  onClose,
  onSaved,
}: {
  bookOptions: ReturnType<typeof bookToPersonOption>[];
  studentOptions: PersonOptions;
  employeeOptions: PersonOptions;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [bookId, setBookId] = useState("");
  const [type, setType] = useState<BorrowerType>("student");
  const [studentId, setStudentId] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [submitted, setSubmitted] = useState(false);

  const personMissing = type === "student" ? !studentId : !employeeId;
  const errors = [!bookId && "Choose the book to reserve.", personMissing && "Choose who it is reserved for."].filter(
    (e): e is string => !!e,
  );

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (errors.length) return;
    submitAction(
      () =>
        api.createLibraryReservation({
          bookId,
          studentId: type === "student" ? studentId : undefined,
          employeeId: type === "employee" ? employeeId : undefined,
        }),
      () => {
        onSaved();
        onClose();
      },
      "Reserved",
    );
  }

  return (
    <Modal
      title="Reserve a book"
      description="Hold a book for someone — it becomes “ready” when a copy is returned."
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="outline" size="lg" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="reservation-form" size="lg">
            Reserve
          </Button>
        </>
      }
    >
      <form id="reservation-form" onSubmit={onSubmit} className="space-y-4" noValidate>
        {submitted ? <FormErrors errors={errors} /> : null}
        <Field label="Book" required error={submitted && !bookId && "Choose the book to reserve."}>
          <PersonPicker className="w-full" placeholder="Search for a book…" value={bookId} onChange={setBookId} options={bookOptions} />
        </Field>
        <BorrowerField
          type={type}
          onTypeChange={setType}
          studentId={studentId}
          employeeId={employeeId}
          onStudentChange={setStudentId}
          onEmployeeChange={setEmployeeId}
          studentOptions={studentOptions}
          employeeOptions={employeeOptions}
          error={submitted && personMissing && "Choose who it is reserved for."}
        />
      </form>
    </Modal>
  );
}

export default function LibraryDashboardPage() {
  const [tab, setTab] = useState<Tab>("books");

  // ── Reference data ───────────────────────────────────────────────
  const categories = useSWR("library-categories", () => api.listBookCategories());
  const studentsPicker = useSWR("students-picker", () => api.listStudentsPicker());
  const employeesPicker = useSWR("employees-picker", () => api.listEmployeesPicker());
  const booksPicker = useSWR("library-books-picker", () => api.listBooksPicker());
  const studentOptions = (studentsPicker.data ?? []).map(studentToPersonOption);
  const employeeOptions = (employeesPicker.data ?? []).map(employeeToPersonOption);
  const bookOptions = (booksPicker.data ?? []).map(bookToPersonOption);

  // ── Books ─────────────────────────────────────────────────────────
  const [booksPage, setBooksPage] = useState(1);
  const books = useSWR(["library-books", booksPage], () => api.listBooks({ page: booksPage, pageSize: 25 }));
  const [bookModal, setBookModal] = useState<{ book: BookRecord | null } | null>(null);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [deletingBook, setDeletingBook] = useState<BookRecord | null>(null);

  function refreshBookLists() {
    books.mutate();
    booksPicker.mutate();
  }

  // ── Circulation ───────────────────────────────────────────────────
  const openTransactions = useSWR("library-open-transactions", () => api.listLibraryTransactions({ open: true }));
  const [issueBookId, setIssueBookId] = useState("");
  const [issueBorrowerType, setIssueBorrowerType] = useState<BorrowerType>("student");
  const [issueStudentId, setIssueStudentId] = useState("");
  const [issueEmployeeId, setIssueEmployeeId] = useState("");
  const [issueSubmitted, setIssueSubmitted] = useState(false);

  // Optional face verification at issue time — reuses this ERP's own
  // Phase 6 biometric infrastructure server-side. Opt-in, never
  // blocking: no capture means no check at all; a capture that doesn't
  // come back MATCHED just surfaces the reason in the error toast and
  // asks for manualOverride.
  const [showIssueFaceCapture, setShowIssueFaceCapture] = useState(false);
  const [issueFaceImageBase64, setIssueFaceImageBase64] = useState<string | null>(null);
  const [issueManualOverride, setIssueManualOverride] = useState(false);

  const issuePersonMissing = issueBorrowerType === "student" ? !issueStudentId : !issueEmployeeId;
  const issueErrors = [!issueBookId && "Choose the book to issue.", issuePersonMissing && "Choose who is borrowing it."].filter(
    (e): e is string => !!e,
  );

  // ── Fines ─────────────────────────────────────────────────────────
  const [fineStatusFilter, setFineStatusFilter] = useState<"PENDING" | "PAID" | "WAIVED" | "">("PENDING");
  const fines = useSWR(["library-fines", fineStatusFilter], () =>
    api.listLibraryFines(fineStatusFilter ? { status: fineStatusFilter } : {}),
  );
  // Same cache key as the list while it is filtered to Pending, so the
  // stat tile and the table share one request.
  const pendingFines = useSWR(["library-fines", "PENDING"], () => api.listLibraryFines({ status: "PENDING" }));
  const [fineModalOpen, setFineModalOpen] = useState(false);

  // ── Reservations ──────────────────────────────────────────────────
  const reservations = useSWR("library-reservations", () => api.listLibraryReservations({}));
  const [reservationModalOpen, setReservationModalOpen] = useState(false);

  // ── Settings & reports ────────────────────────────────────────────
  const settings = useSWR("library-settings", () => api.getLibrarySettings());
  const [settingsForm, setSettingsForm] = useState<{ loanPeriodDays: string; finePerDayRate: string; maxActiveLoans: string } | null>(null);
  const overdue = useSWR("library-overdue", () => api.getLibraryOverdueReport());
  const mostBorrowed = useSWR("library-most-borrowed", () => api.getLibraryMostBorrowedReport());

  const s =
    settingsForm ??
    (settings.data
      ? {
          loanPeriodDays: String(settings.data.loanPeriodDays),
          finePerDayRate: String(settings.data.finePerDayRate),
          maxActiveLoans: String(settings.data.maxActiveLoans),
        }
      : null);

  function refreshCirculation() {
    openTransactions.mutate();
    fines.mutate();
    pendingFines.mutate();
    reservations.mutate();
    overdue.mutate();
    refreshBookLists();
  }

  const activeReservations = (reservations.data ?? []).filter((r) => r.status === "PENDING" || r.status === "READY").length;
  const overdueIds = new Set((overdue.data ?? []).map((o) => o.id));

  return (
    <div className="max-w-6xl space-y-6">
      <PageHeader
        title="Library"
        sub="Catalog, lending, fines and reservations — all in one place."
        actions={
          <>
            <Button type="button" variant="outline" size="lg" onClick={() => setCategoriesOpen(true)}>
              <Tags /> Categories
            </Button>
            <Button type="button" size="lg" onClick={() => setBookModal({ book: null })}>
              <Plus /> Add book
            </Button>
          </>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatCard label="Books in catalog" value={books.data?.total ?? "—"} icon={<BookOpen className="size-4" />} error={!!books.error} onRetry={() => books.mutate()} />
        <StatCard label="Out on loan" value={openTransactions.data?.length ?? "—"} icon={<ArrowRightLeft className="size-4" />} error={!!openTransactions.error} onRetry={() => openTransactions.mutate()} />
        <StatCard label="Overdue" value={overdue.data?.length ?? "—"} icon={<AlarmClock className="size-4" />} hint={overdue.data?.length ? "Needs follow-up" : undefined} error={!!overdue.error} onRetry={() => overdue.mutate()} />
        <StatCard label="Unpaid fines" value={pendingFines.data?.length ?? "—"} icon={<Banknote className="size-4" />} error={!!pendingFines.error} onRetry={() => pendingFines.mutate()} />
        <StatCard label="Reservations waiting" value={reservations.data ? activeReservations : "—"} icon={<Bookmark className="size-4" />} error={!!reservations.error} onRetry={() => reservations.mutate()} />
      </div>

      <TabBar
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "books", label: "Books" },
          { id: "circulation", label: "Lending", count: openTransactions.data?.length },
          { id: "fines", label: "Fines" },
          { id: "reservations", label: "Reservations" },
          { id: "reports", label: "Reports" },
          { id: "settings", label: "Settings" },
        ]}
      />

      {/* ── Books ────────────────────────────────────────────────── */}
      {tab === "books" ? (
        <div className="space-y-3">
          <DataTable
            rows={books.data?.data ?? []}
            empty={
              books.isLoading ? (
                "Loading books…"
              ) : (
                <>
                  No books yet. Click <b>Add book</b> to catalog your first one.
                </>
              )
            }
            columns={[
              {
                key: "title",
                header: "Title",
                primary: true,
                render: (b: BookRecord) => (
                  <div>
                    <div className="font-medium">{b.title}</div>
                    {b.author ? <div className="text-muted-foreground text-xs">{b.author}</div> : null}
                  </div>
                ),
              },
              { key: "isbn", header: "ISBN", render: (b: BookRecord) => b.isbn ?? <span className="text-muted-foreground">—</span> },
              { key: "category", header: "Category", render: (b: BookRecord) => b.category?.name ?? <span className="text-muted-foreground">Uncategorized</span> },
              {
                key: "copies",
                header: "Available",
                render: (b: BookRecord) => (
                  <Badge variant={b.availableCopies === 0 ? "warning" : "success"}>
                    {b.availableCopies} of {b.totalCopies}
                  </Badge>
                ),
              },
            ]}
            actions={(b: BookRecord) => (
              <>
                <Button type="button" size="sm" variant="outline" onClick={() => setBookModal({ book: b })}>
                  Edit
                </Button>
                <Button type="button" size="sm" variant="destructive" onClick={() => setDeletingBook(b)}>
                  Delete
                </Button>
              </>
            )}
          />
          {books.data ? (
            <ListPager page={books.data.page} totalPages={books.data.totalPages} onPrev={() => setBooksPage((p) => Math.max(1, p - 1))} onNext={() => setBooksPage((p) => p + 1)} />
          ) : null}
        </div>
      ) : null}

      {/* ── Lending ──────────────────────────────────────────────── */}
      {tab === "circulation" ? (
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Lend a book</CardTitle>
              <p className="text-muted-foreground text-sm">Pick the book and the borrower. The due date is set automatically from Settings.</p>
            </CardHeader>
            <CardContent>
              <form
                className="space-y-4"
                noValidate
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  setIssueSubmitted(true);
                  if (issueErrors.length) return;
                  submitAction(
                    () =>
                      api.issueBook({
                        bookId: issueBookId,
                        studentId: issueBorrowerType === "student" ? issueStudentId : undefined,
                        employeeId: issueBorrowerType === "employee" ? issueEmployeeId : undefined,
                        faceImageBase64: issueFaceImageBase64 ?? undefined,
                        manualOverride: issueManualOverride,
                      }),
                    () => {
                      setIssueBookId("");
                      setIssueStudentId("");
                      setIssueEmployeeId("");
                      setIssueFaceImageBase64(null);
                      setIssueManualOverride(false);
                      setShowIssueFaceCapture(false);
                      setIssueSubmitted(false);
                      refreshCirculation();
                    },
                    "Book issued",
                  );
                }}
              >
                {issueSubmitted ? <FormErrors errors={issueErrors} /> : null}
                <div className="grid gap-4 md:grid-cols-2">
                  <Field label="Book" required error={issueSubmitted && !issueBookId && "Choose the book to issue."}>
                    <PersonPicker className="w-full" placeholder="Search for a book…" value={issueBookId} onChange={setIssueBookId} options={bookOptions} />
                  </Field>
                  <BorrowerField
                    type={issueBorrowerType}
                    onTypeChange={setIssueBorrowerType}
                    studentId={issueStudentId}
                    employeeId={issueEmployeeId}
                    onStudentChange={setIssueStudentId}
                    onEmployeeChange={setIssueEmployeeId}
                    studentOptions={studentOptions}
                    employeeOptions={employeeOptions}
                    error={issueSubmitted && issuePersonMissing && "Choose who is borrowing it."}
                  />
                </div>

                <div className="bg-muted/40 space-y-2 rounded-lg border p-3">
                  <p className="text-sm font-medium">Check who it is (optional)</p>
                  <p className="text-muted-foreground text-xs">Take a quick photo to confirm the borrower matches their enrolled face. Skip this if face checking isn&apos;t set up.</p>
                  <div className="flex flex-wrap items-center gap-3">
                    <Button type="button" variant="outline" className="h-9" onClick={() => setShowIssueFaceCapture((v) => !v)}>
                      {showIssueFaceCapture ? "Cancel photo" : issueFaceImageBase64 ? "Take photo again" : "Take photo to verify"}
                    </Button>
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={issueManualOverride} onChange={(e) => setIssueManualOverride(e.target.checked)} />
                      Staff approves without a face match
                    </label>
                  </div>
                  {showIssueFaceCapture ? (
                    <CameraCapture
                      onCapture={async ({ blob }) => {
                        setIssueFaceImageBase64(await blobToBase64(blob));
                        setShowIssueFaceCapture(false);
                      }}
                    />
                  ) : issueFaceImageBase64 ? (
                    <p className="text-success text-xs">Photo taken — it will be checked against the borrower&apos;s enrolled face when you issue the book.</p>
                  ) : null}
                </div>

                <Button type="submit" size="lg">
                  Issue book
                </Button>
              </form>
            </CardContent>
          </Card>

          <section className="space-y-3">
            <h2 className="text-base font-semibold">Books out on loan</h2>
            <DataTable
              rows={openTransactions.data ?? []}
              empty={openTransactions.isLoading ? "Loading…" : "Nothing is out on loan right now."}
              columns={[
                { key: "book", header: "Book", primary: true, render: (t: LibraryTransactionRecord) => t.book.title },
                { key: "who", header: "Borrower", render: (t: LibraryTransactionRecord) => borrowerLabel(t) },
                {
                  key: "due",
                  header: "Due back",
                  render: (t: LibraryTransactionRecord) => (
                    <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                      {formatDate(t.dueDate)}
                      {overdueIds.has(t.id) ?<Badge variant="destructive">Overdue</Badge> : null}
                    </span>
                  ),
                },
                {
                  key: "face",
                  header: "Face check",
                  render: (t: LibraryTransactionRecord) =>
                    t.issueFaceVerified ? (
                      <Badge variant={t.issueFaceVerified === "MATCHED" ? "success" : "secondary"}>{t.issueFaceVerified.replace(/_/g, " ").toLowerCase()}</Badge>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    ),
                },
              ]}
              actions={(t: LibraryTransactionRecord) => (
                <Button type="button" size="sm" variant="outline" onClick={() => submitAction(() => api.returnBook(t.id), refreshCirculation, "Book returned")}>
                  Mark returned
                </Button>
              )}
            />
          </section>
        </div>
      ) : null}

      {/* ── Fines ────────────────────────────────────────────────── */}
      {tab === "fines" ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex gap-1.5">
              {(
                [
                  ["PENDING", "Unpaid"],
                  ["PAID", "Paid"],
                  ["WAIVED", "Waived"],
                  ["", "All"],
                ] as const
              ).map(([value, label]) => (
                <Button key={label} type="button" size="sm" variant={fineStatusFilter === value ? "default" : "outline"} onClick={() => setFineStatusFilter(value)}>
                  {label}
                </Button>
              ))}
            </div>
            <Button type="button" variant="outline" onClick={() => setFineModalOpen(true)}>
              <Plus /> Record a lost / damaged fine
            </Button>
          </div>
          <DataTable
            rows={fines.data ?? []}
            empty={fines.isLoading ? "Loading…" : "No fines here."}
            columns={[
              { key: "who", header: "Borrower", primary: true, render: (f: LibraryFineRecord) => borrowerLabel(f) },
              { key: "reason", header: "Reason", render: (f: LibraryFineRecord) => FINE_REASON[f.reason] ?? f.reason },
              {
                key: "amount",
                header: "Amount",
                align: "right",
                render: (f: LibraryFineRecord) => `NPR ${Number(f.amount).toFixed(2)}`,
              },
              {
                key: "status",
                header: "Status",
                render: (f: LibraryFineRecord) => (
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <Badge variant={f.status === "PAID" ? "success" : f.status === "WAIVED" ? "secondary" : "warning"}>{f.status.toLowerCase()}</Badge>
                    {f.invoiceId ? <span className="text-muted-foreground text-xs">on invoice</span> : null}
                  </span>
                ),
              },
            ]}
            actions={(f: LibraryFineRecord) =>
              f.status === "PENDING" ? (
                <>
                  <Button type="button" size="sm" variant="outline" onClick={() => submitAction(() => api.payLibraryFine(f.id), refreshCirculation, "Marked as paid")}>
                    Mark paid
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => submitAction(() => api.waiveLibraryFine(f.id), refreshCirculation, "Fine waived")}>
                    Waive
                  </Button>
                </>
              ) : null
            }
          />
        </div>
      ) : null}

      {/* ── Reservations ─────────────────────────────────────────── */}
      {tab === "reservations" ? (
        <div className="space-y-3">
          <div className="flex justify-end">
            <Button type="button" onClick={() => setReservationModalOpen(true)}>
              <Plus /> Reserve a book
            </Button>
          </div>
          <DataTable
            rows={reservations.data ?? []}
            empty={reservations.isLoading ? "Loading…" : "No reservations."}
            columns={[
              { key: "book", header: "Book", primary: true, render: (r: LibraryReservationRecord) => r.book.title },
              { key: "who", header: "Reserved for", render: (r: LibraryReservationRecord) => borrowerLabel(r) },
              {
                key: "status",
                header: "Status",
                render: (r: LibraryReservationRecord) => (
                  <Badge variant={r.status === "READY" ? "success" : r.status === "PENDING" ? "secondary" : "outline"}>{r.status.toLowerCase()}</Badge>
                ),
              },
            ]}
            actions={(r: LibraryReservationRecord) =>
              r.status === "PENDING" || r.status === "READY" ? (
                <Button type="button" size="sm" variant="outline" onClick={() => submitAction(() => api.cancelLibraryReservation(r.id), refreshCirculation, "Reservation cancelled")}>
                  Cancel
                </Button>
              ) : null
            }
          />
        </div>
      ) : null}

      {/* ── Reports ──────────────────────────────────────────────── */}
      {tab === "reports" ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="space-y-3">
            <h2 className="text-base font-semibold">Overdue books</h2>
            <DataTable
              rows={overdue.data ?? []}
              empty={overdue.isLoading ? "Loading…" : "Nothing is overdue."}
              columns={[
                { key: "book", header: "Book", primary: true, render: (r: LibraryTransactionRecord) => r.book.title },
                { key: "who", header: "Borrower", render: (r: LibraryTransactionRecord) => borrowerLabel(r) },
                { key: "due", header: "Was due", render: (r: LibraryTransactionRecord) => formatDate(r.dueDate) },
              ]}
            />
          </section>
          <section className="space-y-3">
            <h2 className="text-base font-semibold">Most borrowed</h2>
            <DataTable
              rows={(mostBorrowed.data ?? []).map((row, i) => ({ id: String(i), title: row.book?.title ?? "Unknown", count: row.borrowCount }))}
              empty={mostBorrowed.isLoading ? "Loading…" : "No loans yet."}
              columns={[
                { key: "title", header: "Book", primary: true, render: (r) => r.title },
                { key: "count", header: "Times borrowed", align: "right", render: (r) => r.count },
              ]}
            />
          </section>
        </div>
      ) : null}

      {/* ── Settings ─────────────────────────────────────────────── */}
      {tab === "settings" ? (
        <Card className="max-w-2xl">
          <CardHeader>
            <CardTitle>Lending rules</CardTitle>
            <p className="text-muted-foreground text-sm">These apply to every new loan.</p>
          </CardHeader>
          <CardContent>
            {s ? (
              <form
                className="space-y-4"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  submitAction(
                    () =>
                      api.updateLibrarySettings({
                        loanPeriodDays: Number(s.loanPeriodDays),
                        finePerDayRate: Number(s.finePerDayRate),
                        maxActiveLoans: Number(s.maxActiveLoans),
                      }),
                    () => settings.mutate(),
                    "Settings saved",
                  );
                }}
              >
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field label="Loan period (days)" htmlFor="set-loan" hint="How long a book can be kept before it is overdue.">
                    <Input id="set-loan" type="number" min={1} className={formInputClass} value={s.loanPeriodDays} onChange={(e) => setSettingsForm({ ...s, loanPeriodDays: e.target.value })} />
                  </Field>
                  <Field label="Late fine per day (NPR)" htmlFor="set-fine" hint="Charged for each day a book is late.">
                    <Input id="set-fine" type="number" min={0} className={formInputClass} value={s.finePerDayRate} onChange={(e) => setSettingsForm({ ...s, finePerDayRate: e.target.value })} />
                  </Field>
                  <Field label="Books at one time" htmlFor="set-max" hint="The most one person can borrow together.">
                    <Input id="set-max" type="number" min={1} className={formInputClass} value={s.maxActiveLoans} onChange={(e) => setSettingsForm({ ...s, maxActiveLoans: e.target.value })} />
                  </Field>
                </div>
                <Button type="submit" size="lg">
                  Save settings
                </Button>
              </form>
            ) : (
              <p className="text-muted-foreground text-sm">Loading…</p>
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* ── Modals ───────────────────────────────────────────────── */}
      {bookModal ? (
        <BookFormModal book={bookModal.book} categories={categories.data ?? []} onClose={() => setBookModal(null)} onSaved={refreshBookLists} />
      ) : null}
      {categoriesOpen ? <CategoriesModal categories={categories.data ?? []} onChanged={() => categories.mutate()} onClose={() => setCategoriesOpen(false)} /> : null}
      {fineModalOpen ? <FineModal studentOptions={studentOptions} employeeOptions={employeeOptions} onClose={() => setFineModalOpen(false)} onSaved={refreshCirculation} /> : null}
      {reservationModalOpen ? (
        <ReservationModal bookOptions={bookOptions} studentOptions={studentOptions} employeeOptions={employeeOptions} onClose={() => setReservationModalOpen(false)} onSaved={refreshCirculation} />
      ) : null}
      <ConfirmDialog
        open={deletingBook !== null}
        onOpenChange={(open) => !open && setDeletingBook(null)}
        title="Delete this book?"
        description={`“${deletingBook?.title ?? ""}” will be removed from the catalog. This can't be undone.`}
        confirmLabel="Delete"
        variant="destructive"
        onConfirm={() => {
          if (deletingBook) submitDelete(() => api.deleteBook(deletingBook.id), refreshBookLists);
          setDeletingBook(null);
        }}
      />
    </div>
  );
}
