"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppHeader } from "@/components/app-header";
import { DeliveryBadge } from "@/components/delivery-badge";
import { FailedCheckHeaderFix } from "@/components/failed-check-header-fix";
import { useAuth } from "@/hooks/use-auth";
import { fetchMyChecks, markCheckoutSent } from "@/lib/checkout-api";
import { driverUploadMessage } from "@/lib/delivery-status";
import {
  fixQueuedCheckoutHeader,
  reconcileSentCheckoutOutbox,
  retryCheckoutOutbox,
} from "@/lib/checkout-outbox";
import type { HeaderFixField, HeaderFixValues } from "@/lib/checkout-header-fix";
import { buildMyCheckRows, type MyCheckRow } from "@/lib/my-check-rows";
import {
  getCheckoutReports,
  listCheckoutOutbox,
} from "@/lib/storage";
import type { CheckoutReport } from "@/lib/types";

export default function MyChecksPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [rows, setRows] = useState<MyCheckRow[]>([]);
  const [ready, setReady] = useState(false);
  const [finishing, setFinishing] = useState("");
  const [finishNote, setFinishNote] = useState("");
  const [reload, setReload] = useState(0);
  const [headerDrafts, setHeaderDrafts] = useState<Record<string, HeaderFixValues>>({});
  const [headerErrors, setHeaderErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!loading && !user) router.replace("/");
  }, [user, loading, router]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    async function load() {
      await reconcileSentCheckoutOutbox().catch(() => undefined);
      const [outbox, local] = await Promise.all([
        listCheckoutOutbox(),
        getCheckoutReports(),
      ]);
      let remote: CheckoutReport[] = [];
      try {
        remote = await fetchMyChecks();
      } catch {
        remote = [];
      }
      const next = buildMyCheckRows({ outbox, local, remote });
      if (!cancelled) {
        setRows(next);
        setHeaderDrafts((prev) => {
          const merged = { ...prev };
          for (const row of next) {
            if (!row.headerFixFields?.length || merged[row.id]) continue;
            const queued = outbox.find(
              (item) => (item.serverReportId || item.id) === row.id || item.draftId === row.draftId
            );
            merged[row.id] = {
              dispatcherName: queued?.dispatcherName ?? row.dispatcherName ?? "",
              make: queued?.make ?? "",
              model: queued?.model ?? "",
              year: queued ? String(queued.year) : "",
              unitNumber: queued?.unitNumber ?? "",
            };
          }
          return merged;
        });
        setReady(true);
      }
    }
    void load();
    const timer = setInterval(() => void load(), 15000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [user, reload]);

  if (loading || !user) return null;

  async function saveHeaderFix(row: MyCheckRow) {
    if (!row.draftId) {
      setFinishNote("Open this check on the phone that still has it, then fill in the dispatcher.");
      return;
    }
    setFinishing(row.id);
    setFinishNote("");
    setHeaderErrors((prev) => ({ ...prev, [row.id]: "" }));
    try {
      const result = await fixQueuedCheckoutHeader(row.draftId, headerDrafts[row.id] ?? {});
      if (result.error) {
        setHeaderErrors((prev) => ({ ...prev, [row.id]: result.error || "" }));
        return;
      }
      await retryCheckoutOutbox();
      setFinishNote("Trying again. Stay on this page until it says Sent.");
      setReload((value) => value + 1);
    } catch (err) {
      setFinishNote(driverUploadMessage(err instanceof Error ? err.message : "Could not finish sending."));
    } finally {
      setFinishing("");
    }
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <AppHeader title="My recent checks" backHref="/dashboard" />
      <div className="max-w-lg mx-auto px-4 py-6 space-y-3">
        <p className="text-sm text-gray-600">
          Each check is saved on this phone, then uploaded, then marked sent.
          Finish sending keeps trying without changing the check. If a required
          field such as the dispatcher is missing on a Check out, fill it in on that check and
          send the same report again.
        </p>
        {finishNote && (
          <p className="text-sm font-semibold text-gray-800" role="status">
            {finishNote}
          </p>
        )}
        {ready && rows.length === 0 && (
          <p className="text-sm text-gray-500 bg-white rounded-2xl border border-gray-200 p-4">
            No checks yet. Start a checkout report and it will show up here.
          </p>
        )}
        {rows.map((row) => (
          <div key={row.id} className="bg-white rounded-2xl border border-gray-200 p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-semibold text-gray-900">{row.title}</p>
                <p className="text-sm text-gray-600">{row.detail}</p>
              </div>
              <DeliveryBadge
                createdAt={row.createdAt}
                sentAt={row.unfinished ? undefined : row.sentAt}
                localOnly={row.localOnly}
                unfinished={row.unfinished}
              />
            </div>
            {row.note && <p className="mt-2 text-sm text-gray-800">{row.note}</p>}
            {row.headerFixFields && row.headerFixFields.length > 0 && (
              <div className="mt-3">
                <FailedCheckHeaderFix
                  fields={row.headerFixFields as HeaderFixField[]}
                  values={headerDrafts[row.id] ?? { dispatcherName: row.dispatcherName ?? "" }}
                  error={headerErrors[row.id]}
                  saving={finishing === row.id}
                  onChange={(field, value) =>
                    setHeaderDrafts((prev) => ({
                      ...prev,
                      [row.id]: { ...(prev[row.id] ?? {}), [field]: value },
                    }))
                  }
                  onSave={() => void saveHeaderFix(row)}
                />
              </div>
            )}
            {(row.unfinished || !row.sentAt) && (
              <button
                type="button"
                className="mt-3 w-full min-h-[44px] rounded-xl bg-accent text-sm font-semibold text-[#052e16]"
                disabled={finishing === row.id}
                onClick={() => {
                  setFinishing(row.id);
                  setFinishNote("");
                  const run = row.unfinished
                    ? retryCheckoutOutbox().then(() => undefined)
                    : markCheckoutSent(row.id).then(() => undefined);
                  void run
                    .then(() => {
                      setFinishNote("Trying again. Stay on this page until it says Sent.");
                      setReload((value) => value + 1);
                    })
                    .catch((err: Error) => {
                      setFinishNote(driverUploadMessage(err.message || "Could not finish sending."));
                    })
                    .finally(() => setFinishing(""));
                }}
              >
                {finishing === row.id ? "Sending…" : "Finish sending"}
              </button>
            )}
          </div>
        ))}
        <Link href="/checkout" className="block text-center text-sm font-semibold text-brand-700 underline">
          Start a checkout report
        </Link>
      </div>
    </div>
  );
}
