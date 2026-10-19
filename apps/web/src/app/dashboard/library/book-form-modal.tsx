"use client";

import { useRef, useState, useEffect, type FormEvent } from "react";
import { toast } from "sonner";
import type { BookCategoryRecord, BookRecord } from "@education-erp/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Modal } from "@/components/ui/modal";
import { Field, FormErrors, FormSection, formInputClass } from "@/components/ui/form-field";
import { CameraCapture } from "@/components/camera-capture";
import { BarcodeScanner } from "@/components/barcode-scanner";
import { CoverTextSelector } from "@/components/cover-text-selector";
import { api } from "@/lib/api";
import { submitAction, errorMessage } from "@/lib/submit-action";

const EMPTY_BOOK_FORM = {
  title: "",
  isbn: "",
  author: "",
  publisher: "",
  edition: "",
  coverImageUrl: "",
  categoryId: "",
  shelfLocation: "",
  totalCopies: "1",
};

type BookForm = typeof EMPTY_BOOK_FORM;

function formFromBook(b: BookRecord): BookForm {
  return {
    title: b.title,
    isbn: b.isbn ?? "",
    author: b.author ?? "",
    publisher: b.publisher ?? "",
    edition: b.edition ?? "",
    coverImageUrl: b.coverImageUrl ?? "",
    categoryId: b.categoryId ?? "",
    shelfLocation: b.shelfLocation ?? "",
    totalCopies: String(b.totalCopies),
  };
}

function validate(f: BookForm): { title?: string; copies?: string } {
  const copies = Number(f.totalCopies);
  return {
    title: f.title.trim() ? undefined : "Enter the book's title.",
    copies: Number.isInteger(copies) && copies >= 1 ? undefined : "Copies must be a whole number, 1 or more.",
  };
}

// Add / Edit a book in one modal. Left: the form, with plain-language
// hints and every problem listed at once after the first Save attempt
// (Save is never greyed out). Right: "Fill it in faster" — ISBN lookup,
// barcode scan, cover scan and cover-photo upload all only ever
// *prefill* this form for the person to review; nothing here saves a
// book on its own.
export function BookFormModal({
  book,
  categories,
  onClose,
  onSaved,
}: {
  book: BookRecord | null;
  categories: BookCategoryRecord[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<BookForm>(book ? formFromBook(book) : EMPTY_BOOK_FORM);
  const [submitted, setSubmitted] = useState(false);
  const [isbnLookingUp, setIsbnLookingUp] = useState(false);
  const [showCoverScan, setShowCoverScan] = useState(false);
  const [scanningCover, setScanningCover] = useState(false);
  const [showBarcodeScan, setShowBarcodeScan] = useState(false);
  // previewUrl is created at selection time, in the real event handler
  // (never in an effect) — see CoverTextSelector's own comment for why.
  const [pendingCover, setPendingCover] = useState<{ previewUrl: string } | null>(null);
  const pendingUrlRef = useRef<string | null>(null);

  useEffect(
    () => () => {
      if (pendingUrlRef.current) URL.revokeObjectURL(pendingUrlRef.current);
    },
    [],
  );

  const set = <K extends keyof BookForm>(key: K, value: BookForm[K]) => setForm((f) => ({ ...f, [key]: value }));
  const problems = validate(form);
  const errorList = [problems.title, problems.copies].filter((e): e is string => !!e);

  function closeCoverSelector() {
    if (pendingUrlRef.current) URL.revokeObjectURL(pendingUrlRef.current);
    pendingUrlRef.current = null;
    setPendingCover(null);
  }

  async function lookupIsbn(codeOverride?: string) {
    const code = (codeOverride ?? form.isbn).trim();
    if (!code) return;
    setIsbnLookingUp(true);
    try {
      const result = await api.isbnLookupBook(code);
      setForm((f) => ({
        ...f,
        title: result.title ?? f.title,
        isbn: code,
        author: result.author ?? f.author,
        publisher: result.publisher ?? f.publisher,
        coverImageUrl: result.coverImageUrl ?? f.coverImageUrl,
      }));
      toast.success("Filled in from the ISBN — check it before saving");
    } catch (err) {
      toast.error(errorMessage(err, "No book found for that ISBN, or the lookup service can't be reached"));
    } finally {
      setIsbnLookingUp(false);
    }
  }

  function onBarcodeDetected(code: string) {
    setShowBarcodeScan(false);
    setForm((f) => ({ ...f, isbn: code }));
    void lookupIsbn(code);
  }

  async function scanCover(file: File) {
    setScanningCover(true);
    try {
      const result = await api.ocrScanBookCover(file);
      setForm((f) => ({
        ...f,
        title: result.title ?? f.title,
        author: result.author ?? f.author,
        publisher: result.publisher ?? f.publisher,
        edition: result.edition ?? f.edition,
        isbn: result.isbn ?? f.isbn,
      }));
      toast.success(
        result.lowConfidence
          ? "Read the cover (not very sure) — check carefully before saving"
          : "Read the cover — check it before saving",
      );
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't read that cover"));
    } finally {
      setScanningCover(false);
      setShowCoverScan(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (errorList.length) return;
    const payload = {
      ...form,
      categoryId: form.categoryId || undefined,
      totalCopies: Number(form.totalCopies),
    };
    submitAction(
      () => (book ? api.updateBook(book.id, payload) : api.createBook(payload)),
      () => {
        onSaved();
        onClose();
      },
      book ? "Book updated" : "Book added",
    );
  }

  return (
    <Modal
      wide
      title={book ? "Edit book" : "Add a book"}
      description={book ? undefined : "Type the details, or use the shortcuts on the right to fill them in."}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="outline" size="lg" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="book-form" size="lg">
            {book ? "Save changes" : "Add book"}
          </Button>
        </>
      }
    >
      <div className="grid gap-6 lg:grid-cols-5">
        <form id="book-form" onSubmit={onSubmit} className="space-y-5 lg:col-span-3" noValidate>
          {submitted ? <FormErrors errors={errorList} /> : null}

          <FormSection title="About the book">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Title" htmlFor="book-title" required error={submitted && problems.title} hint="As printed on the cover." className="sm:col-span-2">
                <Input id="book-title" className={formInputClass} value={form.title} aria-invalid={submitted && !!problems.title} onChange={(e) => set("title", e.target.value)} />
              </Field>
              <Field label="Author" htmlFor="book-author">
                <Input id="book-author" className={formInputClass} value={form.author} onChange={(e) => set("author", e.target.value)} />
              </Field>
              <Field label="ISBN" htmlFor="book-isbn" hint="The 10 or 13 digit number by the barcode. Press Look up to fill in the rest.">
                <div className="flex gap-2">
                  <Input id="book-isbn" className={formInputClass} inputMode="numeric" placeholder="978…" value={form.isbn} onChange={(e) => set("isbn", e.target.value)} />
                  <Button type="button" variant="outline" className="h-10 shrink-0" disabled={!form.isbn.trim() || isbnLookingUp} onClick={() => lookupIsbn()}>
                    {isbnLookingUp ? "Looking…" : "Look up"}
                  </Button>
                </div>
              </Field>
              <Field label="Publisher" htmlFor="book-publisher">
                <Input id="book-publisher" className={formInputClass} value={form.publisher} onChange={(e) => set("publisher", e.target.value)} />
              </Field>
              <Field label="Edition" htmlFor="book-edition" hint="For example “2nd edition”.">
                <Input id="book-edition" className={formInputClass} value={form.edition} onChange={(e) => set("edition", e.target.value)} />
              </Field>
            </div>
          </FormSection>

          <FormSection title="On the shelf">
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Category" hint="Add categories with “Manage categories”.">
                <NativeSelect
                  className="h-10 w-full"
                  placeholder="Uncategorized"
                  value={form.categoryId}
                  onChange={(v) => set("categoryId", v)}
                  options={categories.map((c) => ({ value: c.id, label: c.name }))}
                />
              </Field>
              <Field label="Shelf location" htmlFor="book-shelf" hint="For example “A-3”.">
                <Input id="book-shelf" className={formInputClass} value={form.shelfLocation} onChange={(e) => set("shelfLocation", e.target.value)} />
              </Field>
              <Field label="Copies" htmlFor="book-copies" required error={submitted && problems.copies} hint="How many copies you own.">
                <Input id="book-copies" type="number" min={1} step={1} className={formInputClass} value={form.totalCopies} aria-invalid={submitted && !!problems.copies} onChange={(e) => set("totalCopies", e.target.value)} />
              </Field>
            </div>
          </FormSection>
        </form>

        <aside className="bg-muted/40 space-y-3 rounded-xl border p-4 lg:col-span-2">
          <div>
            <h3 className="text-sm font-semibold">Fill it in faster</h3>
            <p className="text-muted-foreground text-xs">Skip the typing — these only fill in the form, you still check and save.</p>
          </div>
          <div className="flex flex-col gap-2">
            <Button
              type="button"
              variant="outline"
              className="h-10 justify-start"
              onClick={() => {
                setShowCoverScan(false);
                setShowBarcodeScan((s) => !s);
              }}
            >
              {showBarcodeScan ? "Stop barcode scan" : "Scan the ISBN barcode with the camera"}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-10 justify-start"
              disabled={scanningCover}
              onClick={() => {
                setShowBarcodeScan(false);
                setShowCoverScan((s) => !s);
              }}
            >
              {scanningCover ? "Reading the cover…" : showCoverScan ? "Stop cover scan" : "Take a photo of the cover"}
            </Button>
            <label className="border-input bg-background hover:bg-muted flex h-10 cursor-pointer items-center rounded-lg border px-2.5 text-sm font-medium">
              Upload a cover photo, then pick the title and author
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  if (pendingUrlRef.current) URL.revokeObjectURL(pendingUrlRef.current);
                  const previewUrl = URL.createObjectURL(file);
                  pendingUrlRef.current = previewUrl;
                  setPendingCover({ previewUrl });
                }}
              />
            </label>
          </div>
          {showCoverScan ? <CameraCapture onCapture={({ blob }) => scanCover(new File([blob], "cover.jpg", { type: "image/jpeg" }))} /> : null}
          {showBarcodeScan ? <BarcodeScanner onDetected={onBarcodeDetected} /> : null}
          {pendingCover ? (
            <CoverTextSelector
              previewUrl={pendingCover.previewUrl}
              onCapture={(field, text) => {
                set(field, text);
                toast.success(`Set the ${field} from your selection — check it before saving`);
              }}
              onClose={closeCoverSelector}
            />
          ) : null}
          {form.coverImageUrl ? (
            <div className="flex items-center gap-3 text-xs">
              {/* eslint-disable-next-line @next/next/no-img-element -- an external OpenLibrary cover thumbnail, not an app asset */}
              <img src={form.coverImageUrl} alt="Book cover" className="h-16 rounded border" />
              <span className="text-muted-foreground">Cover picture found for this ISBN.</span>
            </div>
          ) : null}
        </aside>
      </div>
    </Modal>
  );
}
