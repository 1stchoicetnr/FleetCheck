"use client";

import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { fetchMoveCheckOptions, moveCheckoutToUnit } from "@/lib/checkout-api";
import {
  mileageGapLabel,
  moveConfirmText,
  type RankedMoveUnit,
} from "@/lib/move-check";
import type { CheckoutReport } from "@/lib/types";
import { formatMileage } from "@/lib/utils";

export function MoveCheckPanel({
  open,
  reportId,
  fromUnitNumber,
  onClose,
  onMoved,
}: {
  open: boolean;
  reportId: string;
  fromUnitNumber: string;
  onClose: () => void;
  onMoved: (report: CheckoutReport, slack: "skipped" | "sent" | "no_thread" | "failed") => void;
}) {
  const [units, setUnits] = useState<RankedMoveUnit[] | null>(null);
  const [hasSlackThread, setHasSlackThread] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [note, setNote] = useState("");
  const [notifySlack, setNotifySlack] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setUnits(null);
    setSelectedId("");
    setNote("");
    setNotifySlack(false);
    setError("");
    setConfirming(false);
    fetchMoveCheckOptions(reportId)
      .then((data) => {
        if (cancelled) return;
        setUnits(data.units);
        setHasSlackThread(data.hasSlackThread);
        setSelectedId(data.units.find((unit) => unit.suggested)?.id ?? "");
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load units.");
      });
    return () => {
      cancelled = true;
    };
  }, [open, reportId]);

  if (!open) return null;
  const selected = units?.find((unit) => unit.id === selectedId);

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-4"
        role="presentation"
        onClick={busy ? undefined : onClose}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="move-check-title"
          className="w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-2xl bg-white p-5 shadow-xl space-y-4"
          onClick={(event) => event.stopPropagation()}
        >
          <div>
            <h2 id="move-check-title" className="text-lg font-bold text-gray-900">
              Move to the right unit
            </h2>
            <p className="mt-1 text-sm text-gray-600">
              Same fleet only. The closest mileage is marked.
            </p>
          </div>
          {units === null && !error && <p className="text-sm text-gray-500">Loading units…</p>}
          {error && <p className="text-sm font-medium text-red-700">{error}</p>}
          {units && units.length === 0 && (
            <p className="text-sm text-gray-600">No other units in this fleet.</p>
          )}
          {units && units.length > 0 && (
            <fieldset className="space-y-2">
              <legend className="sr-only">Units in this fleet</legend>
              {units.map((unit) => {
                const car = [unit.year, unit.make, unit.model].filter(Boolean).join(" ");
                return (
                  <label
                    key={unit.id}
                    className={`block rounded-xl border px-3 py-2 cursor-pointer ${
                      unit.id === selectedId ? "border-gray-900 bg-gray-50" : "border-gray-300"
                    }`}
                  >
                    <span className="flex items-start gap-2">
                      <input
                        type="radio"
                        name="move-unit"
                        className="mt-1"
                        checked={unit.id === selectedId}
                        onChange={() => setSelectedId(unit.id)}
                      />
                      <span className="min-w-0 text-sm text-gray-800">
                        <span className="font-semibold text-gray-900">
                          {unit.label}
                          {unit.suggested ? " · Closest mileage" : ""}
                        </span>
                        <span className="block text-gray-600">
                          {car}
                          {unit.plate ? ` · ${unit.plate}` : ""}
                        </span>
                        <span className="block text-gray-600">
                          Last odometer: {unit.lastMileage == null ? "none" : formatMileage(unit.lastMileage)}
                          {" · "}
                          {mileageGapLabel(unit.gap)}
                        </span>
                      </span>
                    </span>
                  </label>
                );
              })}
            </fieldset>
          )}
          <label className="block text-sm font-medium text-gray-800">
            Note (optional)
            <input
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={500}
              className="mt-1 w-full rounded-xl border-2 border-gray-300 px-3 py-2 text-sm"
            />
          </label>
          <label className="flex items-start gap-2 text-sm text-gray-800">
            <input
              type="checkbox"
              className="mt-1"
              checked={notifySlack}
              disabled={!hasSlackThread}
              onChange={(event) => setNotifySlack(event.target.checked)}
            />
            <span>
              Also reply in the Slack thread
              {!hasSlackThread && (
                <span className="block text-gray-500">No Slack thread is stored for this check.</span>
              )}
            </span>
          </label>
          <div className="flex gap-2">
            <Button type="button" variant="outline" className="flex-1" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              className="flex-1"
              disabled={busy || !selected}
              onClick={() => setConfirming(true)}
            >
              Move this check
            </Button>
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={confirming && Boolean(selected)}
        title={selected ? moveConfirmText(fromUnitNumber, selected.unitNumber) : "Move this check?"}
        body="Photos, damage, and alerts on this check move with it."
        confirmLabel="Move this check"
        busy={busy}
        onCancel={() => {
          if (!busy) setConfirming(false);
        }}
        onConfirm={() => {
          if (!selected) return;
          setBusy(true);
          setError("");
          void moveCheckoutToUnit(reportId, {
            vehicleId: selected.id,
            note,
            notifySlack,
          })
            .then((result) => {
              setConfirming(false);
              onMoved(result.report, result.slack);
            })
            .catch((err: unknown) => {
              setConfirming(false);
              setError(err instanceof Error ? err.message : "Could not move this check.");
            })
            .finally(() => setBusy(false));
        }}
      />
    </>
  );
}
