import { errorResponse } from "@/lib/server/api-error";
import { NextRequest, NextResponse } from "next/server";
import {
  findVehicleByPlate,
  listVehicles,
  upsertVehicle,
} from "@/lib/server/checkout-repo";
import { isOfficeRequest, assertOfficePin } from "@/lib/server/office-pin";
import { getFleetSettings } from "@/lib/server/checkout-repo";
import { filterVehiclesForDriver } from "@/lib/server/driver-fleets";
import {
  assertFleetInScope,
  assertVehicleInScope,
  companyIdsInScope,
  fleetScopeFor,
} from "@/lib/server/fleet-scope";
import {
  resolveRequestAuth,
  sessionGrantsOffice,
  sessionGrantsUnitEdit,
  type RequestAuth,
} from "@/lib/server/request-auth";
import { parseIncludeArchived } from "@/lib/vehicle-archive";
import { newVehicleCreateDenial } from "@/lib/vehicle-write-access";
import type { Powertrain } from "@/lib/inspection-form";
import { RAD_CAB_COMPANY_ID } from "@/lib/companies";
import { mergeBillingVehicles } from "@/lib/billing-merge-vehicles";
import { pullBillingVehicles } from "@/lib/server/billing-client";
import { vehiclesWithCurrentlyOut } from "@/lib/server/checkout-repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function limitOfficeVehicles<T extends { fleetId?: string }>(
  auth: RequestAuth,
  vehicles: T[]
): Promise<T[]> {
  if (auth.role !== "office" && auth.role !== "manager") return vehicles;
  const scope = await fleetScopeFor(auth);
  if (scope.all) return vehicles;
  const allowed = new Set(scope.fleetIds);
  return vehicles.filter((vehicle) => Boolean(vehicle.fleetId && allowed.has(vehicle.fleetId)));
}

export async function GET(req: NextRequest) {
  try {
    const auth = await resolveRequestAuth(req);
    const orgId = auth.orgId;
    const companyId = req.nextUrl.searchParams.get("companyId") || undefined;
    const plate = req.nextUrl.searchParams.get("plate") || undefined;
    if (companyId && plate) {
      const found = await findVehicleByPlate(orgId, companyId, plate);
      const vehicles = await limitOfficeVehicles(
        auth,
        await filterVehiclesForDriver(auth, found ? [found] : [])
      );
      const vehicle = vehicles[0] ?? null;
      return NextResponse.json(
        { vehicle, vehicles: vehicle ? [vehicle] : [] },
        { headers: { "Cache-Control": "no-store" } }
      );
    }
    // Drivers may list one company's units; the all-company list is office-only.
    if (!companyId && !sessionGrantsOffice(auth)) await assertOfficePin(req);
    const includeArchived = parseIncludeArchived(
      req.nextUrl.searchParams.get("includeArchived")
    );
    const vehicles = await limitOfficeVehicles(
      auth,
      await filterVehiclesForDriver(
        auth,
        await listVehicles(orgId, companyId, { includeArchived })
      )
    );
    let hourlyRecommended: string[] = [];
    let merged = vehicles;
    if (!companyId || companyId === RAD_CAB_COMPANY_ID) {
      const live = await pullBillingVehicles();
      if (live) {
        merged = mergeBillingVehicles(vehicles, live.vehicles);
        hourlyRecommended = live.hourly_recommended_units;
      }
    }
    merged = await vehiclesWithCurrentlyOut(orgId, merged);
    return NextResponse.json(
      { vehicles: merged, hourly_recommended_units: hourlyRecommended },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return errorResponse(err, "Failed to load vehicles");
  }
}

export async function POST(req: Request) {
  try {
    const auth = await resolveRequestAuth(req);
    const body = (await req.json()) as {
      companyId?: string;
      fleetId?: string;
      unitNumber?: string;
      plate?: string;
      make?: string;
      model?: string;
      year?: number;
      powertrain?: Powertrain;
    };
    if (!body.companyId || !body.plate || !body.make || !body.model || body.year == null) {
      return NextResponse.json(
        { error: "Company, plate, year, make, and model are required" },
        { status: 400 }
      );
    }
    const fleetId = body.fleetId?.trim() || "";
    if ((auth.role === "office" || auth.role === "manager") && !fleetId) {
      const existing = await findVehicleByPlate(auth.orgId, body.companyId, body.plate);
      if (!existing) {
        return NextResponse.json(
          {
            error:
              auth.role === "office" ? "Manager access is required." : "Choose a fleet.",
          },
          { status: auth.role === "office" ? 403 : 400 }
        );
      }
      await assertVehicleInScope(auth, existing.id);
      const vehicle = await upsertVehicle(auth.orgId, {
        companyId: existing.companyId,
        unitNumber: existing.unitNumber,
        plate: existing.plate,
        make: existing.make,
        model: existing.model,
        year: existing.year,
        powertrain: body.powertrain ?? existing.powertrain,
      });
      return NextResponse.json({ vehicle }, { status: 200 });
    }
    if (auth.role === "office") {
      return NextResponse.json({ error: "Manager access is required." }, { status: 403 });
    }
    const editor = sessionGrantsUnitEdit(auth) || (await isOfficeRequest(req));
    if (editor && auth.role === "manager") {
      await assertFleetInScope(auth, fleetId);
      const companies = await companyIdsInScope(auth);
      if (companies && !companies.includes(body.companyId)) {
        return NextResponse.json(
          { error: "That fleet is outside your fleets." },
          { status: 403 }
        );
      }
    }
    if (!editor) {
      // Driver (no PIN): may add a new unit only when the office toggle is on,
      // or update just the powertrain of a unit that already exists.
      const orgId = auth.orgId;
      const existing = await findVehicleByPlate(orgId, body.companyId, body.plate);
      if (existing) {
        if (!auth.userId) {
          return NextResponse.json({ error: "Sign in required." }, { status: 401 });
        }
        const vehicle = await upsertVehicle(orgId, {
          companyId: existing.companyId,
          unitNumber: existing.unitNumber,
          plate: existing.plate,
          make: existing.make,
          model: existing.model,
          year: existing.year,
          powertrain: body.powertrain ?? existing.powertrain,
        });
        return NextResponse.json({ vehicle }, { status: 200 });
      }
      const settings = await getFleetSettings(orgId);
      const denial = newVehicleCreateDenial(
        { role: auth.role, userId: auth.userId, officePin: false },
        settings.allowDriverAddVehicles
      );
      if (denial) {
        return NextResponse.json({ error: denial.error }, { status: denial.status });
      }
    }
    const vehicle = await upsertVehicle(auth.orgId, {
      companyId: body.companyId,
      fleetId: body.fleetId?.trim() || undefined,
      unitNumber: body.unitNumber,
      plate: body.plate,
      make: body.make,
      model: body.model,
      year: Number(body.year),
      powertrain: body.powertrain,
    });
    return NextResponse.json({ vehicle }, { status: 201 });
  } catch (err) {
    return errorResponse(err, "Failed to save unit");
  }
}
