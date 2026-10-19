"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { toast } from "sonner";

type Field = "title" | "author";

const FIELD_COPY: Record<Field, { verb: string; label: string }> = {
  title: { verb: "TITLE", label: "title" },
  author: { verb: "AUTHOR", label: "author" },
};

// A minimum drag distance (in displayed pixels) below which a
// mouseup is treated as an accidental click, not a real selection —
// without this, a stray click anywhere on the cover would fire an
// OCR request against a near-empty 1x1 crop.
const MIN_DRAG_PX = 12;

interface DragBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

// Guides a person through manually pointing at the title and then the
// author on an uploaded cover photo, instead of trusting this ERP's
// automatic title/author heuristic (ocrScanCover) to have guessed
// right — useful exactly when that heuristic gets confused (e.g. a
// cover whose layout puts the author above the title). Each selected
// region is cropped client-side and sent to the raw-OCR endpoint
// (ocrScanBookCoverRegion) rather than the field-guessing one, since
// the person has already done the classification by choosing which
// box is which.
export function CoverTextSelector({
  previewUrl,
  onCapture,
  onClose,
}: {
  // Created by the caller at the moment the file was picked (same
  // "create it in the real event handler, not in an effect" precedent
  // as PhotoInput's own onCapture/onChange), not inside this
  // component — an effect that creates an object URL and revokes it on
  // cleanup gets bitten by React 18 Strict Mode's dev-only
  // mount→cleanup→mount double-invoke: the cleanup-without-setup
  // pairing revokes the URL right after creating it, with nothing to
  // re-create it on the second mount. Owning creation/revocation at
  // the selection site instead sidesteps that entirely.
  previewUrl: string;
  onCapture: (field: Field, text: string) => void;
  onClose: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  const [step, setStep] = useState<Field>("title");
  const [captured, setCaptured] = useState<{ title: string | null; author: string | null }>({
    title: null,
    author: null,
  });

  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragBox, setDragBox] = useState<DragBox | null>(null);
  const [reading, setReading] = useState(false);
  const [reviewText, setReviewText] = useState<string | null>(null);

  function pointerPos(e: React.MouseEvent): { x: number; y: number } {
    const rect = containerRef.current!.getBoundingClientRect();
    return {
      x: Math.min(Math.max(e.clientX - rect.left, 0), rect.width),
      y: Math.min(Math.max(e.clientY - rect.top, 0), rect.height),
    };
  }

  function onMouseDown(e: React.MouseEvent) {
    if (reading || reviewText !== null) return;
    const p = pointerPos(e);
    setDragStart(p);
    setDragBox({ x: p.x, y: p.y, w: 0, h: 0 });
  }

  function onMouseMove(e: React.MouseEvent) {
    if (!dragStart) return;
    const p = pointerPos(e);
    setDragBox({
      x: Math.min(dragStart.x, p.x),
      y: Math.min(dragStart.y, p.y),
      w: Math.abs(p.x - dragStart.x),
      h: Math.abs(p.y - dragStart.y),
    });
  }

  async function onMouseUp() {
    const box = dragBox;
    setDragStart(null);
    if (!box || box.w < MIN_DRAG_PX || box.h < MIN_DRAG_PX) {
      setDragBox(null);
      return;
    }
    const img = imgRef.current;
    if (!img) return;

    setReading(true);
    try {
      const scaleX = img.naturalWidth / img.clientWidth;
      const scaleY = img.naturalHeight / img.clientHeight;
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(box.w * scaleX));
      canvas.height = Math.max(1, Math.round(box.h * scaleY));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas not supported");
      ctx.drawImage(
        img,
        box.x * scaleX,
        box.y * scaleY,
        box.w * scaleX,
        box.h * scaleY,
        0,
        0,
        canvas.width,
        canvas.height,
      );
      const blob: Blob = await new Promise((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not read that selection"))), "image/png"),
      );
      const result = await api.ocrScanBookCoverRegion(blob);
      // Collapse to a single line — a title/author field is one line,
      // but a crop can still catch a soft-wrapped second line of text.
      setReviewText(result.text.replace(/\s+/g, " ").trim());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't read that selection — try drawing the box again");
      setDragBox(null);
    } finally {
      setReading(false);
    }
  }

  function confirmReview() {
    if (reviewText === null) return;
    onCapture(step, reviewText);
    setCaptured((c) => ({ ...c, [step]: reviewText }));
    setReviewText(null);
    setDragBox(null);
    if (step === "title" && captured.author === null) setStep("author");
  }

  function retry() {
    setReviewText(null);
    setDragBox(null);
  }

  const bothDone = captured.title !== null && captured.author !== null;
  const copy = FIELD_COPY[step];

  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-sm font-medium">
            {bothDone ? "Both captured" : `Step ${step === "title" ? "1" : "2"} of 2`}
          </p>
          <p className="text-muted-foreground text-xs">
            {reviewText !== null
              ? `Recognized text below — edit it if needed, then confirm it as the ${copy.label}.`
              : bothDone
                ? "Redo either one below, or close this panel."
                : `Draw a box tightly around the ${copy.verb} on the cover image, then release the mouse to read it.`}
          </p>
        </div>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>

      <div
        ref={containerRef}
        className="relative w-full cursor-crosshair overflow-hidden rounded-md border select-none"
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={() => dragStart && onMouseUp()}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- an ephemeral client-side object URL for an in-progress upload, not an app asset Next's image pipeline should optimize */}
        <img ref={imgRef} src={previewUrl} alt="Uploaded cover, for manual title/author selection" className="block w-full" draggable={false} />
        {dragBox ? (
          <div
            className="border-primary bg-primary/20 pointer-events-none absolute border-2"
            style={{ left: dragBox.x, top: dragBox.y, width: dragBox.w, height: dragBox.h }}
          />
        ) : null}
        {reading ? (
          <div className="bg-background/70 absolute inset-0 flex items-center justify-center text-sm font-medium">
            Reading selection…
          </div>
        ) : null}
      </div>

      {reviewText !== null ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-48 flex-1 space-y-1">
            <Input value={reviewText} onChange={(e) => setReviewText(e.target.value)} />
          </div>
          <Button type="button" size="sm" onClick={confirmReview} disabled={!reviewText}>
            Use as {copy.label}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={retry}>
            Draw again
          </Button>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-3 text-xs">
        <span className={captured.title !== null ? "text-foreground" : "text-muted-foreground"}>
          {captured.title !== null ? `✓ Title: "${captured.title}"` : "Title not captured yet"}
        </span>
        <span className={captured.author !== null ? "text-foreground" : "text-muted-foreground"}>
          {captured.author !== null ? `✓ Author: "${captured.author}"` : "Author not captured yet"}
        </span>
      </div>

      {captured.title !== null || captured.author !== null ? (
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => { setStep("title"); setReviewText(null); setDragBox(null); }}>
            Redo title
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => { setStep("author"); setReviewText(null); setDragBox(null); }}>
            Redo author
          </Button>
        </div>
      ) : null}
    </div>
  );
}
