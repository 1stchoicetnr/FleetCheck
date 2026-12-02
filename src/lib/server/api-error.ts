import { NextResponse } from "next/server";
import { AuthError } from "./auth-accounts";
import { OrgAccessError } from "./org-scope";
import { OfficeAuthError } from "./office-pin";
import { SharedBackendError } from "./checkout-repo";
import { PhotoValidationError } from "./photo-store";
import { formatClientErrorLog, type ApiErrorContext } from "@/lib/api-log";
import { driverSafeCreateError, isIntegerSyntaxDbError } from "@/lib/odometer-input";
import {
  PHOTO_STORAGE_DOWN_CODE,
  PHOTO_STORAGE_DRIVER_COPY,
  PhotoStorageDownError,
} from "@/lib/photo-storage-down";

export type { ApiErrorContext };

export class RequestError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** Log the real error server-side; send clients only safe, generic text. */
export function errorResponse(
  err: unknown,
  fallback: string,
  ctx?: ApiErrorContext
): NextResponse {
  if (err instanceof PhotoStorageDownError) {
    console.error(
      `[api] photo storage down${ctx?.reportId ? ` report=${ctx.reportId}` : ""} reason=${err.reason}`
    );
    return NextResponse.json(
      { error: PHOTO_STORAGE_DRIVER_COPY, code: PHOTO_STORAGE_DOWN_CODE },
      { status: 503 }
    );
  }
  const safe = driverSafeCreateError(err, fallback);
  if (safe) {
    if (isIntegerSyntaxDbError(err)) {
      console.error(
        `[api] ${fallback}:${ctx?.reportId ? ` report=${ctx.reportId}` : ""}${
          ctx?.userId ? ` user=${ctx.userId}` : ""
        } integer syntax blocked`,
        err
      );
    } else {
      console.log(formatClientErrorLog(safe.status, safe.error, ctx));
    }
    return NextResponse.json({ error: safe.error }, { status: safe.status });
  }
  if (
    err instanceof OfficeAuthError ||
    err instanceof AuthError ||
    err instanceof RequestError ||
    err instanceof PhotoValidationError ||
    err instanceof OrgAccessError
  ) {
    console.log(formatClientErrorLog(err.status, err.message, ctx));
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  if (err instanceof SharedBackendError && err.status < 500) {
    console.log(formatClientErrorLog(err.status, err.message, ctx));
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  console.error(
    `[api] ${fallback}:${ctx?.reportId ? ` report=${ctx.reportId}` : ""}${
      ctx?.userId ? ` user=${ctx.userId}` : ""
    }`,
    err
  );
  const status = err instanceof SharedBackendError ? err.status : 500;
  return NextResponse.json({ error: fallback }, { status });
}
