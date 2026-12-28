import { isGenericDriverName, SET_NAME_MESSAGE } from "@/lib/driver-name";
import { toClientReport } from "@/lib/photo-url";
import { type ApiErrorContext, errorResponse } from "@/lib/server/api-error";
import { assertDriverMayCheckVehicle } from "@/lib/server/driver-fleets";
import { vehicleIdsInScope } from "@/lib/server/fleet-scope";
import {
  assertCheckoutSubmitter,
  assertOfficeAccess,
  canViewArchivedRecords,
  resolveRequestAuth,
  sessionGrantsOffice,
} from "@/lib/server/request-auth";
import { after, NextRequest, NextResponse } from "next/server";
import { resolveQueuedDriver, queuedCaptureTime } from "@/lib/queued-driver";
import { pgDb } from "@/lib/server/postgres-store";
import { getUser } from "@/lib/server/org-data";
import { slackLinkOrigin } from "@/lib/server/auth-http";
import { upkeepSoon } from "@/lib/server/checkout-upkeep";
import {
  createReport,
  finishReportIfComplete,
  getVehicle,
  listReportPage,
} from "@/lib/server/checkout-repo";
import { OfficeListStatus } from "@/lib/office-list";
import { pollFinish } from "@/lib/checkout-finish";
import type { CheckoutInspectionForm } from "@/lib/inspection-form";
import { CheckoutType } from "@/lib/types";
import { blocksCheckout, OUT_OF_SERVICE_MESSAGE } from "@/lib/out-of-service";
import { RAD_CAB_COMPANY_ID } from "@/lib/companies";
import { billingUnitsMatch } from "@/lib/billing-unit";
import {
  billingCheckoutBlocked,
  billingOutOfServiceMessage,
  parseBillingServiceStatus,
} from "@/lib/billing-vehicle-status";
import { pullBillingVehicles } from "@/lib/server/billing-client";
import {
  missingCheckoutFieldLabels,
  missingCheckoutFieldsError,
  readCheckoutCreateFields,
} from "@/lib/checkout-missing";
import { serverOdometerError } from "@/lib/odometer-input";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Old-app creates keep watching for their photos after answering (see POST).
export const maxDuration = 60;

/** About 50 seconds: an old-app phone uploads 26 photos in 7 batches. */
const OLD_APP_WATCH_TRIES = 10;
const OLD_APP_WATCH_DELAY_MS = 5_000;

const LIST_STATUSES = new Set([
  "all",
  "flagged",
  "pending",
  "pass",
  "conditional",
  "fail",
  "archived",
]);

export async function GET(req: NextRequest) {
  try {
    const auth = await assertOfficeAccess(req);
    const params = req.nextUrl.searchParams;
    const statusParam = params.get("status");
    if (statusParam && !LIST_STATUSES.has(statusParam)) {
      return NextResponse.json({ error: "Unknown status filter" }, { status: 400 });
    }
    const ownerArchive = canViewArchivedRecords(auth);
    if (statusParam === "archived" && !ownerArchive) {
      return NextResponse.json({ error: "Owner access is required." }, { status: 403 });
    }
    const started = performance.now();
    const page = await listReportPage(auth.orgId, {
      includeArchived:
        ownerArchive &&
        (params.get("includeArchived") === "1" || statusParam === "archived"),
      companyId: params.get("companyId") || undefined,
      vehicleId: params.get("vehicleId") || undefined,
      vehicleIds: await vehicleIdsInScope(auth),
      status: (statusParam as OfficeListStatus | null) || undefined,
      limit: params.has("limit") ? Number(params.get("limit")) : undefined,
      offset: params.has("offset") ? Number(params.get("offset")) : undefined,
    });
    const dur = (performance.now() - started).toFixed(1);
    // Safety net: mark sent any finished check the phone never confirmed,
    // and retry Slack posts that failed.
    const origin = slackLinkOrigin(req);
    after(() => upkeepSoon(auth.orgId, origin) ?? undefined);
    return NextResponse.json(page, {
      headers: {
        "Cache-Control": "no-store",
        "Server-Timing": `list;dur=${dur}`,
      },
    });
  } catch (err) {
    return errorResponse(err, "Failed to load reports");
  }
}

export async function POST(req: NextRequest) {
  const ctx: ApiErrorContext = { route: "create" };
  try {
    const auth = await assertCheckoutSubmitter(req);
    ctx.userId = auth.userId;
    ctx.userName = auth.name;
    const orgId = auth.orgId;
    const body = (await req.json()) as {
      companyId?: string;
      vehicleId?: string;
      unitNumber?: string;
      plate?: string;
      year?: number;
      make?: string;
      model?: string;
      odometer?: number;
      driverName?: string;
      dispatcherName?: string;
      type?: CheckoutType;
      inspectionForm?: CheckoutInspectionForm;
      signatureDataUrl?: string;
      signedAt?: string;
      idempotencyKey?: string;
      originalDriverUserId?: string;
      originalDriverName?: string;
      capturedAt?: string;
      mileageConfirmed?: boolean;
      unitSticker?: { unit?: string; confidence?: number; angle?: string; overridden?: boolean; costUsd?: number };
    };
    if (typeof body.idempotencyKey === "string") ctx.reportId = `key:${body.idempotencyKey}`;
    const odometerError = serverOdometerError(body.odometer);
    if (odometerError) {
      console.log(
        `[api-4xx] status=400 route=create report=key:${body.idempotencyKey ?? "none"} user=${auth.userId} error="${odometerError}"`
      );
      return NextResponse.json({ error: odometerError }, { status: 400 });
    }
    const fields = readCheckoutCreateFields({ ...body, type: body.type === "check_in" ? "check_in" : "check_out" });
    if (!fields) {
      const missing = missingCheckoutFieldLabels({
        ...body,
        type: body.type === "check_in" ? "check_in" : "check_out",
      });
      const error = missingCheckoutFieldsError(missing);
      console.log(
        `[api-4xx] status=400 route=create report=key:${body.idempotencyKey ?? "none"} user=${auth.userId} error="${error}"`
      );
      return NextResponse.json({ error, missing }, { status: 400 });
    }
    if (
      body.signatureDataUrl &&
      (!/^data:image\/(png|jpeg|webp);base64,/.test(body.signatureDataUrl) ||
        body.signatureDataUrl.length > 700_000)
    ) {
      return NextResponse.json({ error: "Signature image is invalid or too large" }, { status: 400 });
    }
    if (isGenericDriverName(auth.name)) {
      return NextResponse.json(
        { error: SET_NAME_MESSAGE, code: "driver_name_required" },
        { status: 400 }
      );
    }
    await assertDriverMayCheckVehicle(auth, fields.vehicleId);
    // Office set this unit Out of Service: no new check-outs. A check started
    // before that (sat in a phone's outbox) still goes through.
    const unitNow = await getVehicle(orgId, fields.vehicleId);
    if (unitNow?.companyId === RAD_CAB_COMPANY_ID) {
      const live = (await pullBillingVehicles())?.vehicles.find((row) =>
        billingUnitsMatch(unitNow.unitNumber, row.unit_number)
      );
      if (billingCheckoutBlocked(parseBillingServiceStatus(live?.service_status), body.type)) {
        return NextResponse.json(
          {
            error: billingOutOfServiceMessage(live?.status_reason),
            code: "out_of_service",
          },
          { status: 409 }
        );
      }
    }
    if (
      blocksCheckout(
        unitNow?.outOfService,
        body.type,
        body.inspectionForm?.inspectedAt || body.capturedAt
      )
    ) {
      console.log(
        `[api-4xx] status=409 route=create report=key:${body.idempotencyKey ?? "none"} user=${auth.userId} code=out_of_service`
      );
      return NextResponse.json(
        { error: OUT_OF_SERVICE_MESSAGE, code: "out_of_service" },
        { status: 409 }
      );
    }
    // A check that sat on a shared phone keeps the driver who did it.
    const originalId =
      typeof body.originalDriverUserId === "string" ? body.originalDriverUserId.trim() : "";
    const originalUser =
      originalId && originalId !== auth.userId
        ? await lookupOriginalDriver(orgId, originalId)
        : null;
    const who = resolveQueuedDriver({
      signer: {
        userId: auth.userId!,
        name: auth.name!.trim(),
        office: sessionGrantsOffice(auth),
      },
      original: {
        userId: originalId || undefined,
        name: typeof body.originalDriverName === "string" ? body.originalDriverName : undefined,
      },
      originalUser,
    });
    if (!who.ok) {
      console.log(
        `[api-4xx] status=409 route=create report=key:${body.idempotencyKey ?? "none"} user=${auth.userId} code=driver_mismatch`
      );
      return NextResponse.json({ error: who.message, code: "driver_mismatch" }, { status: 409 });
    }
    if (who.kept) {
      console.log(
        `[checkout-create] key=${body.idempotencyKey ?? "none"} result=kept-original-driver driver="${who.driverName}" sentBy=${auth.userId}`
      );
    }
    const completedAt = queuedCaptureTime(body.capturedAt);
    const report = await createReport(orgId, {
      companyId: fields.companyId,
      vehicleId: fields.vehicleId,
      unitNumber: fields.unitNumber,
      plate: body.plate,
      year: fields.year,
      make: fields.make,
      model: fields.model,
      odometer: fields.odometer,
      // The signed-in person, or the original driver when the office sends a
      // check that sat on a shared phone. Never a typed name.
      driverName: who.driverName,
      dispatcherName: fields.dispatcherName,
      type: body.type === "check_in" ? "check_in" : "check_out",
      inspectionForm: body.inspectionForm,
      signatureDataUrl: body.signatureDataUrl,
      signedAt: body.signedAt,
      driverUserId: who.driverUserId,
      completedAt,
      idempotencyKey:
        typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined,
    }, {
      actor: { role: auth.role, name: auth.name, userId: auth.userId },
      mileageConfirmed: body.mileageConfirmed === true,
      unitSticker: body.unitSticker,
    });
    const origin = slackLinkOrigin(req);
    if (!body.idempotencyKey) {
      // Old cached app (before Oct 20). It creates the check with no photos,
      // uploads them in later requests, and never sends the "sent" step. Each
      // upload finishes the check when the last photo lands; as a backstop this
      // request keeps checking for a short while after it answers the phone.
      let finished = report;
      try {
        const now = await finishReportIfComplete(orgId, report.id, {
          appOrigin: origin,
          source: "create-old-app",
        });
        if (now.report) finished = now.report;
        if (now.action === "wait") {
          after(async () => {
            const result = await pollFinish(
              async () =>
                (await finishReportIfComplete(orgId, report.id, {
                  appOrigin: origin,
                  source: "create-old-app-watch",
                })).action,
              { tries: OLD_APP_WATCH_TRIES, delayMs: OLD_APP_WATCH_DELAY_MS }
            ).catch((err) => {
              console.log(
                `[checkout-legacy] report=${report.id} result=watch-failed ${err instanceof Error ? err.message : String(err)}`
              );
              return null;
            });
            if (result) {
              console.log(
                `[checkout-legacy] report=${report.id} result=watch-${result.action} tries=${result.tries}`
              );
            }
          });
        }
      } catch (err) {
        console.log(
          `[checkout-legacy] report=${report.id} result=sent-failed ${err instanceof Error ? err.message : String(err)}`
        );
      }
      console.log(`[checkout-legacy] report=${report.id} result=created-old-app`);
      return NextResponse.json(
        { report: toClientReport(finished), reload: true },
        { status: 201, headers: { "X-Inspekt-Reload": "1" } }
      );
    }
    if (report.status === "complete" && !report.sentAt) {
      // A red precheck needs no photos. Finish it now in case the phone drops off.
      after(() =>
        finishReportIfComplete(orgId, report.id, { appOrigin: origin, source: "create" })
          .then(() => undefined)
          .catch(() => undefined)
      );
    }
    return NextResponse.json({ report: toClientReport(report) }, { status: 201 });
  } catch (err) {
    return errorResponse(err, "Failed to create report", ctx);
  }
}

async function lookupOriginalDriver(
  orgId: string,
  id: string
): Promise<{ id: string; name: string } | null> {
  try {
    const row = (await getUser(pgDb(), orgId, id)) as { id?: unknown; name?: unknown } | undefined;
    if (!row || typeof row.name !== "string") return null;
    return { id: String(row.id), name: row.name };
  } catch {
    return null;
  }
}
