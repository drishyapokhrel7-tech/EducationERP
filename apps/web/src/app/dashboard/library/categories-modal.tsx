"use client";

import { useState, type FormEvent } from "react";
import type { BookCategoryRecord } from "@education-erp/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Field, formInputClass } from "@/components/ui/form-field";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { api } from "@/lib/api";
import { submitAction, submitDelete } from "@/lib/submit-action";

// Book categories (Fiction, Science, …) in a modal of their own — they
// are set up once and rarely touched, so they no longer take up room on
// the Books page itself.
export function CategoriesModal({
  categories,
  onChanged,
  onClose,
}: {
  categories: BookCategoryRecord[];
  onChanged: () => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState({ name: "", code: "" });
  const [submitted, setSubmitted] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState({ name: "", code: "" });
  const [deleting, setDeleting] = useState<BookCategoryRecord | null>(null);

  function add(e: FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (!form.name.trim() || !form.code.trim()) return;
    submitAction(
      () => api.createBookCategory(form),
      () => {
        setForm({ name: "", code: "" });
        setSubmitted(false);
        onChanged();
      },
      "Category added",
    );
  }

  return (
    <Modal title="Book categories" description="Group books so they're easier to find — for example Fiction, Science or Nepali Literature." onClose={onClose}>
      <div className="space-y-5">
        {categories.length === 0 ? (
          <p className="text-muted-foreground rounded-lg border border-dashed p-4 text-center text-sm">No categories yet — add your first one below.</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {categories.map((c) =>
              editingId === c.id ? (
                <li key={c.id} className="p-3">
                  <form
                    className="flex flex-wrap items-end gap-2"
                    onSubmit={(e: FormEvent) => {
                      e.preventDefault();
                      submitAction(
                        () => api.updateBookCategory(c.id, editForm),
                        () => {
                          setEditingId(null);
                          onChanged();
                        },
                        "Category updated",
                      );
                    }}
                  >
                    <Field label="Name" className="min-w-40 flex-1">
                      <Input className={formInputClass} value={editForm.name} onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))} />
                    </Field>
                    <Field label="Short code" className="w-28">
                      <Input className={formInputClass} value={editForm.code} onChange={(e) => setEditForm((f) => ({ ...f, code: e.target.value }))} />
                    </Field>
                    <Button type="submit" size="lg">
                      Save
                    </Button>
                    <Button type="button" size="lg" variant="outline" onClick={() => setEditingId(null)}>
                      Cancel
                    </Button>
                  </form>
                </li>
              ) : (
                <li key={c.id} className="flex items-center justify-between gap-2 px-3 py-2.5 text-sm">
                  <span>
                    <span className="font-medium">{c.name}</span> <span className="text-muted-foreground">({c.code})</span>
                  </span>
                  <span className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setEditingId(c.id);
                        setEditForm({ name: c.name, code: c.code });
                      }}
                    >
                      Edit
                    </Button>
                    <Button type="button" size="sm" variant="destructive" onClick={() => setDeleting(c)}>
                      Delete
                    </Button>
                  </span>
                </li>
              ),
            )}
          </ul>
        )}

        <form onSubmit={add} className="space-y-3 rounded-lg border p-3" noValidate>
          <p className="text-sm font-medium">Add a category</p>
          <div className="flex flex-wrap items-start gap-3">
            <Field label="Name" htmlFor="cat-name" required error={submitted && !form.name.trim() && "Enter a name."} className="min-w-40 flex-1">
              <Input id="cat-name" className={formInputClass} placeholder="Science" value={form.name} aria-invalid={submitted && !form.name.trim()} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
            </Field>
            <Field label="Short code" htmlFor="cat-code" required hint="2–4 letters, e.g. SCI." error={submitted && !form.code.trim() && "Enter a code."} className="w-32">
              <Input id="cat-code" className={formInputClass} placeholder="SCI" value={form.code} aria-invalid={submitted && !form.code.trim()} onChange={(e) => setForm((f) => ({ ...f, code: e.target.value }))} />
            </Field>
          </div>
          <Button type="submit" size="lg">
            Add category
          </Button>
        </form>
      </div>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Delete this category?"
        description={`“${deleting?.name ?? ""}” will be removed. A category that still has books in it can't be deleted — move those books to another category first.`}
        confirmLabel="Delete"
        variant="destructive"
        onConfirm={() => {
          if (deleting) submitDelete(() => api.deleteBookCategory(deleting.id), onChanged);
          setDeleting(null);
        }}
      />
    </Modal>
  );
}
