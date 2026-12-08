import {
  buildUnitMoveEntry,
  decideMove,
  mayOpenMove,
  MOVE_ROLE_ERROR,
  rankMoveUnits,
  slackMoveReply,
  unitsShareFleet,
  type MoveScope,
} from "@/lib/move-check";
import { toClientReport } from "@/lib/photo-url";
import { shortUnitLabel } from "@/lib/repair-report";
import { errorResponse } from "@/lib/server/api-error";
import {
  checkoutSlackThread,
  getReport,
  getVehicle,
  listVehicles,
  moveReportToVehicle,
} from "@/lib/server/checkout-repo";
import { companyIdsInScope, fleetScopeFor } from "@/lib/server/fleet-scope";
import { assertOfficeAccess, resolveRequestAuth, type RequestAuth } from "@/lib/server/request-auth";
import { slackBotFromEnv } from "@/lib/server/slack-delivery";
import { postSlackApiMessage, type SlackHttp } from "@/lib/slack-upload";
import { formatUnitLabel } from "@/lib/utils";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function mover(req: Request): Promise<
  { auth: RequestAuth; scope: MoveScope } | { response: NextResponse }
> {
  const session = await resolveRequestAuth(req);
  if (session.role === "driver") {
    return { response: NextResponse.json({ error: MOVE_ROLE_ERROR }, { status: 403 }) };
  }
  const auth = await assertOfficeAccess(req);
  const fleets = await fleetScopeFor(auth);
  if (fleets.all) return { auth, scope: { assignedFleetIds: null, assignedCompanyIds: null } };
  const companies = await companyIdsInScope(auth);
  return {
    auth,
    scope: { assignedFleetIds: fleets.fleetIds, assignedCompanyIds: companies ?? [] },
  };
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const gate = await mover(req);
    if ("response" in gate) return gate.response;
    const { id } = await params;
    const report = await getReport(gate.auth.orgId, id);
    if (!report) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const source = await getVehicle(gate.auth.orgId, report.vehicleId);
    const allowed = mayOpenMove({
      role: gate.auth.role,
      sourceFound: Boolean(source),
      sourceFleetId: source?.fleetId ?? null,
      sourceCompanyId: source?.companyId ?? report.companyId,
      ...gate.scope,
    });
    if (!allowed.ok) {
      return NextResponse.json({ error: allowed.error }, { status: allowed.status });
    }
    const vehicles = await listVehicles(gate.auth.orgId, report.companyId, { includeArchived: true });
    const units = rankMoveUnits(
      report.odometer,
      report.vehicleId,
      vehicles.filter((vehicle) => source && unitsShareFleet(source, vehicle))
    );
    const thread = await checkoutSlackThread(gate.auth.orgId, id);
    return NextResponse.json(
      { units, hasSlackThread: Boolean(thread?.ts) },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return errorResponse(err, "Failed to load units");
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const gate = await mover(req);
    if ("response" in gate) return gate.response;
    const { id } = await params;
    const body = (await req.json().catch(() => ({}))) as {
      vehicleId?: unknown;
      note?: unknown;
      notifySlack?: unknown;
    };
    const vehicleId = typeof body.vehicleId === "string" ? body.vehicleId.trim() : "";
    if (!vehicleId) {
      return NextResponse.json({ error: "Choose a unit." }, { status: 400 });
    }
    const report = await getReport(gate.auth.orgId, id);
    if (!report) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const source = await getVehicle(gate.auth.orgId, report.vehicleId);
    const target = await getVehicle(gate.auth.orgId, vehicleId);
    const decision = decideMove({
      role: gate.auth.role,
      sourceFound: Boolean(source),
      targetFound: Boolean(target),
      sameVehicle: Boolean(source && target && source.id === target.id),
      targetArchived: Boolean(target?.archivedAt),
      sourceFleetId: source?.fleetId ?? null,
      targetFleetId: target?.fleetId ?? null,
      sourceCompanyId: source?.companyId ?? "",
      targetCompanyId: target?.companyId ?? "",
      ...gate.scope,
    });
    if (!decision.ok || !source || !target) {
      const denied = decision.ok
        ? { status: 404, error: "Not found" }
        : decision;
      return NextResponse.json({ error: denied.error }, { status: denied.status });
    }
    const saved = await moveReportToVehicle(gate.auth.orgId, {
      reportId: report.id,
      targetVehicleId: target.id,
      entry: buildUnitMoveEntry({
        at: new Date().toISOString(),
        by: gate.auth.name || "Office",
        byUserId: gate.auth.userId,
        fromVehicleId: source.id,
        fromUnitNumber: report.unitNumber,
        toVehicleId: target.id,
        toUnitNumber: target.unitNumber,
        note: body.note,
      }),
      alertLabel: formatUnitLabel(target.unitNumber, target.plate),
      digestLabel: shortUnitLabel(target),
    });
    let slack: "skipped" | "sent" | "no_thread" | "failed" = "skipped";
    if (body.notifySlack === true) {
      slack = await replyInSlackThread(gate.auth.orgId, report.id, target.unitNumber, gate.auth.name || "Office");
    }
    return NextResponse.json({ report: toClientReport(saved), slack });
  } catch (err) {
    return errorResponse(err, "Failed to move this check");
  }
}

async function replyInSlackThread(
  orgId: string,
  reportId: string,
  unitNumber: string,
  by: string
): Promise<"sent" | "no_thread" | "failed"> {
  try {
    const thread = await checkoutSlackThread(orgId, reportId);
    const reply = slackMoveReply({ notify: true, threadTs: thread?.ts, unitNumber, by });
    if (!reply.post) return "no_thread";
    const bot = slackBotFromEnv();
    const channel = thread?.channel || bot?.channelId;
    if (!bot?.token || !channel) return "failed";
    await postSlackApiMessage(fetch as unknown as SlackHttp, {
      token: bot.token,
      channel,
      text: reply.text,
      threadTs: reply.threadTs,
    });
    return "sent";
  } catch {
    console.error("[move-check] slack reply failed");
    return "failed";
  }
}
