import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/server/api-error";
import { assertCheckoutSubmitter } from "@/lib/server/request-auth";
import { getPublicCompanySettings } from "@/lib/server/checkout-repo";
import { cleanPhotoCheckSettings } from "@/lib/photo-check";
import { gatewayToken } from "@/lib/server/photo-check-run";
import { photoCheckSpend } from "@/lib/server/photo-check-wire";
import { readUnitSticker } from "@/lib/unit-sticker-read";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_IMAGE_CHARS = 1_200_000;

/** One small read of the unit number painted on the vehicle. A skip never blocks the phone. */
export async function POST(req: Request) {
  try {
    const auth = await assertCheckoutSubmitter(req);
    const body = (await req.json().catch(() => ({}))) as { dataUrl?: unknown };
    const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl : "";
    if (!dataUrl.startsWith("data:image/") || dataUrl.length > MAX_IMAGE_CHARS) {
      return NextResponse.json({ skipped: "failed" });
    }
    const settings = cleanPhotoCheckSettings((await getPublicCompanySettings(auth.orgId)).photoCheck);
    const spent = await photoCheckSpend(auth.orgId).catch(() => ({ spend: 0, calls: 0 }));
    const result = await readUnitSticker({
      settings,
      spentUsd: spent.spend,
      token: await gatewayToken(),
      imageDataUrl: dataUrl,
      fetch: (url, init) => fetch(url, init),
    });
    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err, "Could not read the unit number");
  }
}
