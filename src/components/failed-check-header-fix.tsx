"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  headerFixFieldLabel,
  type HeaderFixField,
  type HeaderFixValues,
} from "@/lib/checkout-header-fix";

export function FailedCheckHeaderFix({
  fields,
  values,
  error,
  saving,
  onChange,
  onSave,
}: {
  fields: HeaderFixField[];
  values: HeaderFixValues;
  error?: string;
  saving?: boolean;
  onChange: (field: HeaderFixField, value: string) => void;
  onSave: () => void;
}) {
  if (fields.length === 0) return null;
  return (
    <div className="rounded-2xl border-2 border-amber-500 bg-white p-4 space-y-3">
      <h3 className="text-base font-bold text-gray-900">Fix this check</h3>
      <p className="text-sm text-gray-700">
        Fill in what is missing, then send the same check again. Photos and the signature stay on
        this check. This will not create a second report.
      </p>
      {fields.map((field) => (
        <Input
          key={field}
          id={`header-fix-${field}`}
          label={headerFixFieldLabel(field)}
          value={values[field] == null ? "" : String(values[field])}
          inputMode={field === "year" || field === "odometer" ? "numeric" : undefined}
          autoComplete="off"
          placeholder={
            field === "dispatcherName" ? "Who is dispatching right now?" : undefined
          }
          onChange={(event) => onChange(field, event.target.value)}
        />
      ))}
      {error && <p className="text-sm font-medium text-red-600">{error}</p>}
      <Button size="lg" className="w-full" type="button" onClick={onSave} disabled={saving}>
        {saving ? "Sending…" : "Save and send"}
      </Button>
    </div>
  );
}
