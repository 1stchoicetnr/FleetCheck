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
  discardDriverUnsentCheck,
  fixQueuedCheckoutHeader,
  reconcileSentCheckoutOutbox,
  restoreCheckoutDraftFromOutbox,
  restoreCheckoutDraftFromServer,
  retryCheckoutOutbox,
  sendCheckWithoutMissingPhotos,
} from "@/lib/checkout-outbox";
import type { HeaderFixField, HeaderFixValues } from "@/lib/checkout-header-fix";
import { buildMyCheckRows, type MyCheckRow } from "@/lib/my-check-rows";
import {
  SEND_WITHOUT_PHOTOS_LABEL,
  stillFailingNote,
  UNSENT_NEW_CHECK_NOTE,
} from "@/lib/my-check-failure";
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
  const [confirmDiscard, setConfirmDiscard] = useState("");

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
              odometer: queued ? String(queued.odometer) : "",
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

  async function reloadRows(): Promise<MyCheckRow[]> {
    await reconcileSentCheckoutOutbox().catch(() => undefined);
    const [outbox, local] = await Promise.all([listCheckoutOutbox(), getCheckoutReports()]);
    let remote: CheckoutReport[] = [];
    try {
      remote = await fetchMyChecks();
    } catch {
      remote = [];
    }
    return buildMyCheckRows({ outbox, local, remote });
  }

  async function noteAfterRetry(row: MyCheckRow) {
    const next = await reloadRows();
    setRows(next);
    const still = next.find((item) => item.id === row.id);
    if (!still || still.sentAt) {
      setFinishNote("");
      return;
    }
    const outbox = await listCheckoutOutbox();
    const queued = outbox.find(
      (item) => (item.serverReportId || item.id) === row.id || item.draftId === row.draftId
    );
    setFinishNote(stillFailingNote(queued?.lastError ? driverUploadMessage(queued.lastError) : still.failureReason));
  }

  async function saveHeaderFix(row: MyCheckRow) {
    if (!row.draftId) {
      setFinishNote("Open this check on the phone that still has it, then fill in the missing fields.");
      return;
    }
    setFinishing(row.id);
    setFinishNote("");
    setHeaderErrors((prev) => ({ ...prev, [row.id]: "" }));
    try {
      if (user) await restoreCheckoutDraftFromOutbox(row.draftId, user.id);
      const result = await fixQueuedCheckoutHeader(row.draftId, headerDrafts[row.id] ?? {});
      if (result.error) {
        setHeaderErrors((prev) => ({ ...prev, [row.id]: result.error || "" }));
        return;
      }
      await retryCheckoutOutbox();
      await noteAfterRetry(row);
      setReload((value) => value + 1);
    } catch (err) {
      setFinishNote(driverUploadMessage(err instanceof Error ? err.message : "Could not finish sending."));
    } finally {
      setFinishing("");
    }
  }

  async function openFix(row: MyCheckRow) {
    if (!user) return;
    setFinishing(row.id);
    setFinishNote("");
    try {
      if (row.draftId && row.outboxId) {
        await restoreCheckoutDraftFromOutbox(row.draftId, user.id);
        router.push(row.fixHref || `/checkout/${row.draftId}?fix=1`);
        return;
      }
      if (row.serverReportId) {
        const draft = await restoreCheckoutDraftFromServer(row.serverReportId, user.id);
        router.push(row.fixHref || `/checkout/${draft.id}?fix=1`);
        return;
      }
      if (row.draftId) {
        await restoreCheckoutDraftFromOutbox(row.draftId, user.id);
        router.push(row.fixHref || `/checkout/${row.draftId}?fix=1`);
      }
    } catch (err) {
      setFinishNote(err instanceof Error ? err.message : "Could not open this check.");
    } finally {
      setFinishing("");
    }
  }

  const hasUnsent = rows.some((row) => row.unfinished || !row.sentAt);

  return (
    <div className="min-h-screen bg-gray-50">
      <AppHeader title="My recent checks" backHref="/dashboard" />
      <div className="max-w-lg mx-auto px-4 py-6 space-y-3">
        <p className="text-sm text-gray-600">
          Each check is saved on this phone, then uploaded, then marked sent.
          Finish sending keeps trying without changing the check. If something
          is missing, tap Fix this check, fill it in, and send the same report again.
        </p>
        {hasUnsent && (
          <p className="text-sm text-gray-800">{UNSENT_NEW_CHECK_NOTE}</p>
        )}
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
            {row.failureReason && (
              <p className="mt-2 text-sm font-medium text-amber-950">{row.failureReason}</p>
            )}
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
            {row.canFix && (
              <button
                type="button"
                className="mt-3 w-full min-h-[44px] rounded-xl border border-amber-700 text-sm font-semibold text-amber-950"
                disabled={finishing === row.id}
                onClick={() => void openFix(row)}
              >
                Fix this check
              </button>
            )}
            {row.canSendWithoutPhotos && (
              <button
                type="button"
                className="mt-3 w-full min-h-[44px] rounded-xl border border-amber-700 text-sm font-semibold text-amber-950"
                disabled={finishing === row.id}
                onClick={() => {
                  setFinishing(row.id);
                  setFinishNote("");
                  void sendCheckWithoutMissingPhotos({
                    outboxId: row.outboxId,
                    draftId: row.draftId,
                    serverReportId: row.serverReportId,
                  })
                    .then(() => {
                      setFinishNote("Sent to the office without the missing photos.");
                      setReload((value) => value + 1);
                    })
                    .catch((err: Error) => {
                      setFinishNote(driverUploadMessage(err.message || "Could not send this check."));
                    })
                    .finally(() => setFinishing(""));
                }}
              >
                {SEND_WITHOUT_PHOTOS_LABEL}
              </button>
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
                    .then(() => noteAfterRetry(row))
                    .catch((err: Error) => {
                      setFinishNote(driverUploadMessage(err.message || "Could not finish sending."));
                    })
                    .finally(() => setFinishing(""));
                }}
              >
                {finishing === row.id ? "Sending…" : "Finish sending"}
              </button>
            )}
            {row.canDiscard && confirmDiscard !== row.id && (
              <button
                type="button"
                className="mt-3 w-full min-h-[44px] rounded-xl border border-red-700 text-sm font-semibold text-red-800"
                disabled={finishing === row.id}
                onClick={() => setConfirmDiscard(row.id)}
              >
                Discard
              </button>
            )}
            {row.canDiscard && confirmDiscard === row.id && (
              <div className="mt-3 space-y-2 rounded-xl border border-red-200 bg-red-50 p-3">
                <p className="text-sm text-red-950">
                  Discard this unsent check? Photos on this phone will be lost, and any office
                  copy that was never sent will be archived. A check that already sent cannot
                  be discarded.
                </p>
                <button
                  type="button"
                  className="w-full min-h-[44px] rounded-xl bg-red-700 text-sm font-semibold text-white"
                  disabled={finishing === row.id}
                  onClick={() => {
                    setFinishing(row.id);
                    setFinishNote("");
                    void discardDriverUnsentCheck({
                      outboxId: row.outboxId,
                      draftId: row.draftId,
                      serverReportId: row.serverReportId,
                    })
                      .then(() => {
                        setConfirmDiscard("");
                        setFinishNote("Discarded. You can start a new check.");
                        setReload((value) => value + 1);
                      })
                      .catch((err: Error) => {
                        setFinishNote(err.message || "Could not discard this check.");
                      })
                      .finally(() => setFinishing(""));
                  }}
                >
                  Yes, discard this check
                </button>
                <button
                  type="button"
                  className="w-full min-h-[44px] rounded-xl border border-gray-300 text-sm font-semibold"
                  onClick={() => setConfirmDiscard("")}
                >
                  Keep check
                </button>
              </div>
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
