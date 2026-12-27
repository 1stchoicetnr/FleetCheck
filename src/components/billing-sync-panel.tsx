"use client";

import { useState } from "react";
import { retryBillingSync } from "@/lib/checkout-api";
import { officeActionButtonClass } from "@/components/office-page-actions";

export function BillingSyncPanel({ reportId }: { reportId?: string }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");

  async function run() {
    setBusy(true);
    setError("");
    setResult("");
    try {
      const data = await retryBillingSync(reportId);
      const unmatched = data.unmatched_drivers.length
        ? ` Unmatched drivers: ${data.unmatched_drivers.join(", ")}.`
        : "";
      const errors = data.errors.length ? ` Errors: ${data.errors.join(" ")}` : "";
      setResult(
        `Inserted ${data.inserted}, updated ${data.updated}, skipped ${data.skipped}.${unmatched}${errors}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sync to Rad Cab Billing.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-line bg-surface px-4 py-3 space-y-2">
      <button
        type="button"
        onClick={() => void run()}
        disabled={busy}
        className={officeActionButtonClass}
      >
        {busy
          ? "Syncing…"
          : reportId
            ? "Push this check to Rad Cab Billing"
            : "Retry / backfill Rad Cab Billing"}
      </button>
      {result ? <p className="text-sm text-gray-700">{result}</p> : null}
      {error ? <p className="text-sm text-red-700">{error}</p> : null}
    </div>
  );
}
