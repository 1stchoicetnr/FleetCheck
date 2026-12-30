"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { AppHeader } from "@/components/app-header";
import { CheckoutAccountBanner } from "@/components/checkout-account-notice";
import { CHECKOUT_ACCOUNT_MESSAGE } from "@/lib/checkout-account";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { GuidedPhotoCapture, type KnownDamagePrompt } from "@/components/guided-photo-capture";
import { PhotoCapture } from "@/components/photo-capture";
import { onFileDamage, reportedDamagePrompts } from "@/lib/on-file-damage";
import { assessMileage, mileageOverrideAllowed, odometerNearEnough, referencePhotoForUnit, roleMayCorrectOdometer } from "@/lib/odometer-range";
import { isUnitStickerAngle, judgeUnitSticker, unitStickerMismatchMessage } from "@/lib/unit-sticker";
import { unitKey } from "@/lib/photo-check";
import { driverUnitLabel, driverUnitWithPlate, unitConfirmPrompt } from "@/lib/driver-unit";
import type { KnownDamageItem } from "@/lib/checkout-api";
import { closeUpAngle, firstMissingCloseUp, precheckDamageSlots } from "@/lib/damage-closeup";
import { photoAngleLabel } from "@/lib/photo-flags";
import { SignaturePad } from "@/components/signature-pad";
import { CheckoutMissingList } from "@/components/checkout-missing-list";
import { blockerButtonLabel, checkoutBlockers, type CheckoutBlocker } from "@/lib/checkout-blockers";
import { useAuth } from "@/hooks/use-auth";
import { canStartCheckout } from "@/lib/fleet-config";
import { canSkipPhotosForTesting } from "@/lib/dev-config";
import {
  photoStepsForCompany,
  publicCompanySettings,
  usesClover as cloverEnabled,
} from "@/lib/company-settings";
import type { PublicCompanySettings } from "@/lib/company-settings";
import {
  getCachedCompanies,
  getCachedVehicles,
  getCheckoutDraft,
  listCheckoutOutbox,
  saveCachedCompanies,
  saveCachedVehicles,
  saveCheckoutDraft,
} from "@/lib/storage";
import {
  fetchBillingHandoffState,
  fetchCompanies,
  fetchCompanySettings,
  fetchKnownDamage,
  fetchPriorReports,
  fetchVehicles,
  readUnitStickerPhoto,
  SharedVehicle,
} from "@/lib/checkout-api";
import {
  discardDriverUnsentCheck,
  fixQueuedCheckoutHeader,
  restoreCheckoutDraftFromOutbox,
  restoreCheckoutDraftFromServer,
  retryCheckoutOutbox,
  submitCheckoutFromDraft,
} from "@/lib/checkout-outbox";
import { inspectionAnswersChanged } from "@/lib/checkout-driver-fix";
import { driverUploadMessage } from "@/lib/delivery-status";
import { isDriverFixableOutboxError } from "@/lib/checkout-missing";
import {
  DISPATCHER_REQUIRED_MESSAGE,
  dispatcherNameError,
  headerFixFieldsForQueuedCheck,
  type HeaderFixField,
  type HeaderFixValues,
} from "@/lib/checkout-header-fix";
import { FailedCheckHeaderFix } from "@/components/failed-check-header-fix";
import { isPhotoStorageDownMessage, PHOTO_STORAGE_DRIVER_COPY } from "@/lib/photo-storage-down";
import { isOdometerFixableMessage, odometerStartError, parseOdometerInput } from "@/lib/odometer-input";
import { isGenericDriverName } from "@/lib/driver-name";
import { BillingHandoffBanner } from "@/components/billing-handoff-banner";
import { billingHandoffCheckoutPath, type BillingHandoffState } from "@/lib/billing-query";
import {
  completeBillingHandoff,
  mergeBillingHandoffState,
  readStoredBillingHandoff,
  writeStoredBillingHandoff,
} from "@/lib/billing-handoff-client";
import {
  billingHandoffSubmitRedirect,
  recoverBillingHandoffState,
} from "@/lib/billing-handoff-nav";
import { advanceSwitchFlow } from "@/lib/billing-switch";
import { validateBillingReturnUrl } from "@/lib/billing-return-url";
import {
  CheckoutDraft,
  CheckoutReport,
  Company,
  PhotoAngle,
} from "@/lib/types";
import { downloadCheckoutReportFile } from "@/lib/pdf-download";
import {
  applyPowertrainToForm,
  canContinueToPhotos,
  CLOVER_SERIAL_LABEL,
  cloverSerialOf,
  createEmptyInspectionForm,
  inferPowertrain,
  isPrecheckRed,
  validateInspectionForm,
} from "@/lib/inspection-form";
import { formatCheckoutTime } from "@/lib/checkout-slack";
import {
  checkoutTypeLabel,
  dispatcherRequiredFor,
  isQuickReturn,
  photoStepsForCheck,
  quickReturnFuelError,
  signatureRequiredFor,
} from "@/lib/quick-return";
import { compressImage, formatDateOnly } from "@/lib/utils";
import { PHOTO_EXAMPLE_PATHS } from "@/lib/photo-examples";
import { InspectionFormFields } from "@/components/inspection-form-fields";
import { InspectionFormSummary } from "@/components/inspection-form-summary";
import { Check } from "lucide-react";
import { restoreNaturalOrientation } from "@/lib/orientation";
import { useCheckoutFeedbackMeta } from "@/components/checkout-feedback";

function odometerLabel(value: string): string {
  const parsed = parseOdometerInput(value);
  if (parsed.ok) return `${parsed.miles.toLocaleString("en-US")} mi`;
  const typed = value.trim();
  return typed ? `${typed} mi` : "—";
}

function vehicleFromDraft(draft: CheckoutDraft): SharedVehicle {
  return {
    id: draft.vehicleId,
    companyId: draft.companyId,
    unitNumber: draft.unitNumber || "Unit",
    plate: draft.plate || "",
    make: draft.make,
    model: draft.model,
    year: Number(draft.year) || 0,
    createdAt: draft.updatedAt,
  };
}

function companyFromDraft(draft: CheckoutDraft): Company {
  return {
    id: draft.companyId,
    name: draft.companyName || "Company",
    slug: "cached",
    checklistId: draft.checklistId || "radcab_default",
    createdAt: draft.updatedAt,
  };
}

function CheckoutCapturePage() {
  const params = useParams();
  const router = useRouter();
  const { user, loading } = useAuth();
  const draftId = params.id as string;
  const searchParams = useSearchParams();

  const [draft, setDraft] = useState<CheckoutDraft | null>(null);
  const [vehicle, setVehicle] = useState<SharedVehicle | null>(null);
  const [company, setCompany] = useState<Company | null>(null);
  const [photos, setPhotos] = useState<Partial<Record<PhotoAngle, string>>>({});
  const [photoFlags, setPhotoFlags] = useState<
    NonNullable<CheckoutDraft["photoFlags"]>
  >({});
  const [signatureDataUrl, setSignatureDataUrl] = useState("");
  const [signedAt, setSignedAt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState("");
  const [uploadPercent, setUploadPercent] = useState(0);
  const [uploadEstimate, setUploadEstimate] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [completed, setCompleted] = useState<CheckoutReport | null>(null);
  const [handoffReturnUrl, setHandoffReturnUrl] = useState<string | null>(null);
  const [handoffNotice, setHandoffNotice] = useState("");
  const [handoff, setHandoff] = useState<BillingHandoffState>({});
  const [savedOnPhone, setSavedOnPhone] = useState(false);
  const [photosReady, setPhotosReady] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [inspectionForm, setInspectionForm] = useState(() =>
    createEmptyInspectionForm("gas")
  );
  const [phase, setPhase] = useState<"inspect" | "photos" | "review">("inspect");
  const [companySettings, setCompanySettings] = useState<PublicCompanySettings | null>(null);
  const [showPrecheckErrors, setShowPrecheckErrors] = useState(false);
  const [knownDamage, setKnownDamage] = useState<KnownDamagePrompt[]>([]);
  const [photoJump, setPhotoJump] = useState<{ angle: PhotoAngle; seq: number } | null>(null);
  const [priorPhotos, setPriorPhotos] = useState<{
    driverName: string;
    photos: Partial<Record<PhotoAngle, string>>;
  } | null>(null);
  const [fleetVehicles, setFleetVehicles] = useState<SharedVehicle[]>([]);
  const [referencePhoto, setReferencePhoto] = useState("");
  const [unitReading, setUnitReading] = useState(false);
  const [odometerEdit, setOdometerEdit] = useState("");
  const [odometerFixTried, setOdometerFixTried] = useState(false);
  const odometerEditFor = useRef("");
  const odometerOverrideRef = useRef<number | undefined>(undefined);
  const mileageConfirmRef = useRef<string | undefined>(undefined);
  const dispatcherOverrideRef = useRef<string | undefined>(undefined);
  const [headerFixFields, setHeaderFixFields] = useState<HeaderFixField[]>([]);
  const [headerFixValues, setHeaderFixValues] = useState<HeaderFixValues>({});
  const [headerFixError, setHeaderFixError] = useState("");
  const [headerFixSaving, setHeaderFixSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const signedFormRef = useRef<string>("");

  useCheckoutFeedbackMeta({
    unitId: vehicle?.id,
    unitNumber: vehicle?.unitNumber,
    plate: vehicle?.plate,
    pagePhase: completed ? "complete" : phase,
    driverName: draft?.driverName || user?.name,
  });

  useEffect(() => {
    if (!draft || odometerEditFor.current === draft.id) return;
    odometerEditFor.current = draft.id;
    setOdometerEdit(draft.odometer);
  }, [draft]);

  useEffect(() => {
    if (user && !canStartCheckout(user.role)) router.replace("/dashboard");
  }, [user, router]);

  useEffect(() => {
    const stored = readStoredBillingHandoff();
    setHandoff(stored);
    if (validateBillingReturnUrl(stored.returnUrl) && stored.action) return;
    let cancelled = false;
    void fetchBillingHandoffState()
      .then((data) => {
        if (cancelled) return;
        const next = recoverBillingHandoffState(stored, data.handoff);
        setHandoff(next);
        writeStoredBillingHandoff(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    void restoreNaturalOrientation();
  }, []);

  useEffect(() => {
    if (!draft?.vehicleId || phase !== "photos") return;
    const vehicleId = draft.vehicleId;
    let cancelled = false;
    // Damage on file for this unit (known, or reported on an earlier check and
    // not reviewed yet): those slots ask Same as before / New damage.
    // If it can't load (no signal), the walkaround works as before.
    const parsedReading = parseOdometerInput(draft.odometer);
    const reading = parsedReading.ok ? parsedReading.miles : undefined;
    void Promise.all([
      fetchKnownDamage(vehicleId).catch(() => [] as KnownDamageItem[]),
      fetchPriorReports(vehicleId, undefined, 20, reading).catch(() => [] as CheckoutReport[]),
    ]).then(([known, reports]) => {
      if (cancelled) return;
      const now = new Date().toISOString();
      const onFile = onFileDamage(reports, known, now, reading);
      const prompts: KnownDamagePrompt[] = [
        ...known.filter((item) => !item.repairedAt),
        ...reportedDamagePrompts(onFile, formatCheckoutTime),
      ];
      setKnownDamage(prompts);
      const prior = [...reports]
        .filter((report) => odometerNearEnough(reading, report.odometer))
        .sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt))[0];
      if (!prior) {
        setPriorPhotos(null);
        return;
      }
      const photos: Partial<Record<PhotoAngle, string>> = {};
      for (const photo of prior.photos) {
        if (photo.dataUrl) photos[photo.angle] = photo.dataUrl;
      }
      setPriorPhotos({ driverName: prior.driverName, photos });
    });
    return () => {
      cancelled = true;
    };
  }, [draft?.vehicleId, draft?.odometer, phase]);

  useEffect(() => {
    if (!draft?.vehicleId || draft.confirmedVehicleId === draft.vehicleId) return;
    const vehicleId = draft.vehicleId;
    const parsed = parseOdometerInput(draft.odometer);
    const reading = parsed.ok ? parsed.miles : undefined;
    let cancelled = false;
    void fetchPriorReports(vehicleId, undefined, 20, reading)
      .then((reports) => {
        if (cancelled) return;
        setReferencePhoto(referencePhotoForUnit(reports, reading)?.dataUrl ?? "");
      })
      .catch(() => {
        if (!cancelled) setReferencePhoto("");
      });
    return () => {
      cancelled = true;
    };
  }, [draft?.vehicleId, draft?.odometer, draft?.confirmedVehicleId]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (loading) return;
      let d = await getCheckoutDraft(draftId);
      if (!d && user?.id) {
        d = (await restoreCheckoutDraftFromOutbox(draftId, user.id).catch(() => undefined)) ?? undefined;
      }
      if (!d && user?.id && draftId.startsWith("fix-")) {
        d = await restoreCheckoutDraftFromServer(draftId.slice(4), user.id).catch(() => undefined);
      }
      if (cancelled) return;
      if (!d) {
        router.replace("/checkout");
        return;
      }
      setDraft(d);
      setPhotos(d.photos);
      setPhotoFlags(d.photoFlags ?? {});
      setSignatureDataUrl(d.signatureDataUrl ?? "");
      setSignedAt(d.signedAt ?? "");
      setHeaderFixValues({
        dispatcherName: d.dispatcherName,
        make: d.make,
        model: d.model,
        year: d.year,
        unitNumber: d.unitNumber,
      });
      const queued = (await listCheckoutOutbox().catch(() => [])).find((item) => item.draftId === d.id);
      const fixing = Boolean(searchParams.get("fix") || searchParams.get("focus") === "odometer");
      if (queued && searchParams.get("focus") !== "odometer" && !fixing) {
        const fields = headerFixFieldsForQueuedCheck({ ...queued, type: queued.type ?? d.type });
        if (fields.length > 0) {
          setHeaderFixFields(fields);
          setHeaderFixValues({
            dispatcherName: queued.dispatcherName || d.dispatcherName,
            make: queued.make || d.make,
            model: queued.model || d.model,
            year: String(queued.year || d.year),
            unitNumber: queued.unitNumber || d.unitNumber,
            odometer: String(queued.odometer || d.odometer),
          });
          setSavedOnPhone(true);
          setSubmitError(
            queued.lastError
              ? driverUploadMessage(queued.lastError)
              : DISPATCHER_REQUIRED_MESSAGE
          );
        }
      } else if (
        dispatcherRequiredFor(d.type) &&
        (searchParams.get("fix") === "header" ||
          (d.signedAt && dispatcherNameError(d.dispatcherName)))
      ) {
        setHeaderFixFields(["dispatcherName"]);
        if (d.signedAt && !fixing) {
          setSavedOnPhone(true);
          setSubmitError(DISPATCHER_REQUIRED_MESSAGE);
        }
      }
      const powertrain = inferPowertrain(d.make, d.model, d.inspectionForm?.powertrain);
      const form = applyPowertrainToForm(
        d.inspectionForm ??
          createEmptyInspectionForm(powertrain, {
            inspectedAt: new Date().toISOString(),
          }),
        powertrain
      );
      setInspectionForm(form);
      const formOk = validateInspectionForm(form, powertrain, {
        includeClover: cloverEnabled(null, d.companyId),
      }).ok;
      const resumeReview = searchParams.get("phase") === "review" && formOk;
      const fix = searchParams.get("fix");
      if (fix === "inspect") {
        setPhase("inspect");
      } else if (fix === "photos") {
        setPhase("photos");
      } else if (fix === "signature") {
        setPhase("review");
      } else if (isQuickReturn(d.type)) {
        setPhase(resumeReview ? "review" : "photos");
      } else {
        setPhase(resumeReview ? "review" : formOk && !isPrecheckRed(form) ? "photos" : "inspect");
      }
      signedFormRef.current = JSON.stringify(form);
      const applyUnit = (found: SharedVehicle | null, companies: Company[]) => {
        setVehicle(found);
        if (found?.archivedAt) {
          setLoadError(
            "This unit is archived / out of service. Ask Office to unarchive it before submitting a new checkout."
          );
        }
        setCompany(companies.find((item) => item.id === d.companyId) ?? companyFromDraft(d));
      };
      try {
        const [vehicles, companies] = await Promise.all([
          fetchVehicles(d.companyId, { includeArchived: true }),
          fetchCompanies(),
        ]);
        if (cancelled) return;
        void saveCachedCompanies(companies);
        void saveCachedVehicles(d.companyId, vehicles);
        setFleetVehicles(vehicles);
        applyUnit(vehicles.find((item) => item.id === d.vehicleId) ?? null, companies);
      } catch {
        if (cancelled) return;
        const [cachedVehicles, cachedCompanies] = await Promise.all([
          getCachedVehicles(d.companyId),
          getCachedCompanies(),
        ]);
        if (cancelled) return;
        const companies = cachedCompanies?.length ? cachedCompanies : [companyFromDraft(d)];
        setFleetVehicles((cachedVehicles as SharedVehicle[] | undefined) ?? []);
        const cached = cachedVehicles?.find((item) => item.id === d.vehicleId);
        const found = (cached as SharedVehicle | undefined) ?? vehicleFromDraft(d);
        applyUnit(found, companies);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [draftId, router, searchParams, user?.id, loading]);

  useEffect(() => {
    if (!draft || !vehicle) return;
    const next = inferPowertrain(draft.make, draft.model, vehicle.powertrain);
    setInspectionForm((prev) => applyPowertrainToForm(prev, next));
  }, [draft, vehicle]);

  useEffect(() => {
    if (!signedAt || !signatureDataUrl) return;
    const current = JSON.stringify(inspectionForm);
    if (!signedFormRef.current) {
      signedFormRef.current = current;
      return;
    }
    let previous: unknown;
    try {
      previous = JSON.parse(signedFormRef.current);
    } catch {
      previous = undefined;
    }
    if (
      inspectionAnswersChanged(
        previous as typeof inspectionForm | undefined,
        inspectionForm
      )
    ) {
      setSignatureDataUrl("");
      setSignedAt("");
      signedFormRef.current = current;
    }
  }, [inspectionForm, signedAt, signatureDataUrl]);

  useEffect(() => {
    if (!draft || draft.id !== draftId) return;
    const timer = setTimeout(() => {
      void saveCheckoutDraft({
        ...draft,
        photos,
        photoFlags,
        inspectionForm,
        signatureDataUrl: signatureDataUrl || undefined,
        signedAt: signedAt || undefined,
        unitNumber: vehicle?.unitNumber || draft.unitNumber,
        plate: vehicle?.plate || draft.plate,
        companyName: company?.name || draft.companyName,
        checklistId: company?.checklistId || draft.checklistId,
      });
    }, 600);
    return () => clearTimeout(timer);
  }, [draft, draftId, photos, photoFlags, inspectionForm, signatureDataUrl, signedAt, vehicle, company]);

  useEffect(() => {
    if (!isQuickReturn(draft?.type) && isPrecheckRed(inspectionForm)) setPhase("inspect");
  }, [inspectionForm, draft?.type]);

  useEffect(() => {
    void fetchCompanySettings().then(setCompanySettings).catch(() => {});
  }, []);

  const returning = isQuickReturn(draft?.type);
  const steps = photoStepsForCheck(
    draft?.type,
    photoStepsForCompany(
      companySettings ?? publicCompanySettings(null),
      draft?.companyId || company?.id
    )
  );
  const required = steps.filter((s) => s.required);
  const allFilled = required.every((s) => photos[s.angle]);
  const powertrain = inferPowertrain(
    draft?.make,
    draft?.model,
    vehicle?.powertrain || inspectionForm.powertrain
  );
  const usesClover = cloverEnabled(companySettings, draft?.companyId);
  const inspectionOptions = { includeClover: usesClover };
  const inspectionValid = returning
    ? (() => {
        const fuelError = quickReturnFuelError(inspectionForm, powertrain);
        return fuelError
          ? { ok: false as const, error: fuelError, missing: ["fuelGauge" as const], form: inspectionForm }
          : { ok: true as const, error: "", missing: [] as never[], form: inspectionForm };
      })()
    : validateInspectionForm(inspectionForm, powertrain, inspectionOptions);
  const redPark = !returning && isPrecheckRed(inspectionValid.ok ? inspectionValid.form : inspectionForm);
  const photosNeeded = !redPark;
  // Damage needs its car-diagram tap and close-up before the photos count as done.
  const precheckSlots = precheckDamageSlots(inspectionForm);
  const closeUpGap = canSkipPhotosForTesting()
    ? undefined
    : firstMissingCloseUp(required.map((s) => s.angle), photoFlags, photos, precheckSlots);
  /** Every walkaround photo is taken (close-ups may still be missing). */
  const photosFilled = !photosNeeded || allFilled || canSkipPhotosForTesting() || photosReady;
  // One list of what is still missing. The driver always sees it with a
  // tap-to-jump, and the button shows the first reason instead of a count that
  // already reads "done" (the old "Review when 27/27 photos are filled").
  const unitHold = unitReading
    ? "Checking the unit number on the photo."
    : draft?.unitRead?.status === "mismatch" && !draft.unitRead.overridden
      ? unitStickerMismatchMessage(draft.unitRead.unit || "", vehicle?.unitNumber || draft.unitNumber || "")
      : null;
  const blockers = checkoutBlockers({
    precheckOk: inspectionValid.ok,
    precheckError: inspectionValid.ok ? undefined : inspectionValid.error,
    redPark,
    steps,
    photos,
    flags: photoFlags,
    precheckSlots,
    skipPhotos: canSkipPhotosForTesting(),
    photosReady,
    signed: Boolean(signatureDataUrl),
    unitHold,
    skipSignature: returning,
  });
  const canSubmit = blockers.length === 0;

  const jumpToBlocker = (blocker: CheckoutBlocker) => {
    if (blocker.kind === "precheck") {
      setShowPrecheckErrors(true);
      setPhase("inspect");
      window.setTimeout(() => {
        const invalid = document.querySelector<HTMLElement>(
          "[data-precheck-field].border-red-500, [data-precheck-field] .border-red-500, [data-precheck-field] .text-red-600"
        );
        invalid
          ?.closest("[data-precheck-field]")
          ?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 80);
      return;
    }
    if (blocker.kind === "unit") {
      setPhase("photos");
      window.setTimeout(() => {
        document.getElementById("unit-sticker")?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 80);
      return;
    }
    if (blocker.kind === "signature") {
      setPhase(redPark ? "inspect" : "photos");
      window.setTimeout(() => {
        document
          .querySelector<HTMLElement>("[data-signature-pad]")
          ?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 80);
      return;
    }
    setPhase("photos");
    setPhotoJump((prev) => ({ angle: blocker.angle, seq: (prev?.seq ?? 0) + 1 }));
  };

  const tryContinueToPhotos = () => {
    if (!canContinueToPhotos(inspectionForm, powertrain, inspectionOptions)) {
      setShowPrecheckErrors(true);
      setPhase("inspect");
      window.setTimeout(() => {
        const invalid = document.querySelector<HTMLElement>(
          "[data-precheck-field].border-red-500, [data-precheck-field] .border-red-500, [data-precheck-field] .text-red-600"
        );
        invalid
          ?.closest("[data-precheck-field]")
          ?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 50);
      return;
    }
    setShowPrecheckErrors(false);
    setPhase("photos");
  };

  const handleSubmit = useCallback(async () => {
    if (!draft || !vehicle) return;
    if (!user) {
      setSubmitError(CHECKOUT_ACCOUNT_MESSAGE);
      return;
    }
    if (isGenericDriverName(user.name)) {
      setSubmitError("Your signed-in name can't be a placeholder like Driver. Ask Office for a real name.");
      return;
    }
    if (signatureRequiredFor(draft.type) && !signatureDataUrl) {
      setSubmitError("Sign the report before submitting.");
      return;
    }
    const dispatcher = (dispatcherOverrideRef.current ?? draft.dispatcherName).trim();
    if (dispatcherRequiredFor(draft.type) && !dispatcher) {
      setHeaderFixFields(["dispatcherName"]);
      setSubmitError(DISPATCHER_REQUIRED_MESSAGE);
      setSavedOnPhone(true);
      return;
    }
    if (!inspectionValid.ok) {
      setSubmitError(inspectionValid.error);
      setShowPrecheckErrors(true);
      setPhase(isQuickReturn(draft.type) ? "photos" : "inspect");
      return;
    }
    if (isPrecheckRed(inspectionValid.form) === false) {
      const missing = required.filter((s) => !photos[s.angle]);
      if (missing.length && !canSkipPhotosForTesting() && !photosReady) {
        setSubmitError(
          isQuickReturn(draft.type)
            ? "Take the dash photo showing mileage and fuel."
            : `Finish the photo walkaround (${required.length - missing.length}/${required.length}).`
        );
        setPhase("photos");
        return;
      }
    }
    if (closeUpGap && !isPrecheckRed(inspectionValid.form)) {
      setSubmitError(
        `Damage on ${photoAngleLabel(closeUpGap).toLowerCase()} needs a tap on the car diagram and a close-up photo.`
      );
      setPhase("photos");
      return;
    }
    const override = odometerOverrideRef.current;
    odometerOverrideRef.current = undefined;
    const parsedOdometer = parseOdometerInput(override ?? draft.odometer);
    if (!parsedOdometer.ok) {
      setSubmitError(parsedOdometer.message);
      setSavedOnPhone(false);
      router.replace(`/checkout/${draft.id}?focus=odometer`);
      return;
    }
    const mileage = assessMileage({
      entered: parsedOdometer.miles,
      lastMileage: vehicle.lastMileage,
      vehicleId: vehicle.id,
      fleetId: vehicle.fleetId,
      units: fleetVehicles.length ? fleetVehicles : [vehicle],
    });
    const mileageConfirmed = mileageOverrideAllowed(
      user.role,
      (mileageConfirmRef.current ?? draft.mileageConfirmedKey) === `${vehicle.id}:${parsedOdometer.miles}`
    );
    if (mileage.blocked && !mileageConfirmed && mileage.message) {
      setSubmitError(mileage.message);
      setSavedOnPhone(false);
      router.replace(`/checkout/${draft.id}?focus=odometer`);
      return;
    }
    setSubmitting(true);
    setSubmitError("");
    setSavedOnPhone(false);
    setUploadProgress("Saving report…");
    try {
      const capturedAt = new Date().toISOString();
      const result = await submitCheckoutFromDraft({
        draftId: draft.id,
        companyId: draft.companyId,
        vehicleId: draft.vehicleId,
        unitNumber: vehicle.unitNumber,
        plate: vehicle.plate,
        year: Number(draft.year) || vehicle.year,
        make: draft.make || vehicle.make,
        model: draft.model || vehicle.model,
        odometer: parsedOdometer.miles,
        driverName: user.name,
        driverUserId: user.id,
        dispatcherName: dispatcherOverrideRef.current ?? draft.dispatcherName,
        type: draft.type,
        inspectionForm: {
          ...inspectionValid.form,
          inspectedAt: capturedAt,
        },
        signatureDataUrl: signatureDataUrl || undefined,
        signedAt: draft.signedAt || signedAt || capturedAt,
        photos,
        photoFlags,
        mileageConfirmed,
        unitSticker:
          draft.unitRead?.unit && draft.unitRead.status !== "skipped"
            ? {
                unit: draft.unitRead.unit,
                confidence: draft.unitRead.confidence ?? 0,
                angle: draft.unitRead.angle,
                overridden: draft.unitRead.overridden === true,
                costUsd: draft.unitRead.costUsd,
              }
            : undefined,
        onProgress: (message, percent) => {
          setUploadProgress(message);
          setUploadPercent(percent);
          setUploadEstimate(message);
        },
      });
      if (result.state === "sent") {
        setCompleted(result.report);
        let currentHandoff = mergeBillingHandoffState(readStoredBillingHandoff(), handoff);
        if (!validateBillingReturnUrl(currentHandoff.returnUrl) || !currentHandoff.action) {
          try {
            const data = await fetchBillingHandoffState();
            currentHandoff = recoverBillingHandoffState(currentHandoff, data.handoff);
            writeStoredBillingHandoff(currentHandoff);
            setHandoff(currentHandoff);
          } catch {
            // Keep going with whatever this tab already stored.
          }
        }
        const advanced = advanceSwitchFlow(currentHandoff, result.report.type);
        if (!advanced.done && advanced.next) {
          const nextState = {
            ...currentHandoff,
            action: "switch" as const,
            switchStep: advanced.next.switchStep,
            unit: undefined,
          };
          writeStoredBillingHandoff(nextState);
          setHandoff(nextState);
          setHandoffNotice("Return saved. Next: check out the new unit.");
          window.setTimeout(() => {
            router.push(billingHandoffCheckoutPath(nextState));
          }, 1400);
        } else {
          const returnUrl = billingHandoffSubmitRedirect(
            currentHandoff.returnUrl,
            advanced.redirectToReturnUrl
          );
          if (returnUrl) {
            setHandoffReturnUrl(returnUrl);
            setHandoffNotice("Check saved. Returning to the Driver Portal…");
            await completeBillingHandoff();
            window.location.assign(returnUrl);
          }
        }
      }
      else {
        setSavedOnPhone(true);
        if (result.error) {
          setSubmitError(driverUploadMessage(result.error));
          const fields = headerFixFieldsForQueuedCheck({
            lastError: result.error,
            dispatcherName: dispatcherOverrideRef.current ?? draft.dispatcherName,
            make: draft.make,
            model: draft.model,
            year: draft.year,
            unitNumber: draft.unitNumber,
            type: draft.type,
          });
          if (fields.length > 0) setHeaderFixFields(fields);
        }
      }
    } catch (err) {
      setSavedOnPhone(true);
      setSubmitError(
        err instanceof Error
          ? err.message
          : "Saved on this phone. It will send when the signal is back."
      );
    } finally {
      setSubmitting(false);
      setUploadProgress("");
    }
  }, [
    user,
    draft,
    vehicle,
    photos,
    photoFlags,
    signatureDataUrl,
    signedAt,
    inspectionValid,
    required,
    photosReady,
    closeUpGap,
    router,
    fleetVehicles,
    handoff,
  ]);

  if (loading || !draft || (!vehicle && !loadError)) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <p className="animate-pulse text-brand-600 font-semibold">
          Loading checkout…
        </p>
      </div>
    );
  }

  if (loadError || !vehicle) {
    return (
      <div className="min-h-screen bg-gray-50">
        <AppHeader title="Checkout" backHref="/checkout" />
        <p className="text-center text-red-600 px-4 py-12">
          {loadError || "Unit not found on the shared server."}
        </p>
      </div>
    );
  }

  const openDraft = draft;
  const odometerProblem =
    isOdometerFixableMessage(submitError) || !parseOdometerInput(openDraft.odometer).ok;
  const showOdometerFix = searchParams.get("focus") === "odometer" || !parseOdometerInput(openDraft.odometer).ok;
  const fixParsed = parseOdometerInput(odometerEdit);
  const fixMileage =
    showOdometerFix && fixParsed.ok
      ? assessMileage({
          entered: fixParsed.miles,
          lastMileage: vehicle.lastMileage,
          vehicleId: vehicle.id,
          fleetId: vehicle.fleetId,
          units: fleetVehicles.length ? fleetVehicles : [vehicle],
        })
      : null;
  const needsUnitConfirm =
    openDraft.confirmedVehicleId !== vehicle.id &&
    searchParams.get("focus") !== "odometer" &&
    Object.keys(photos).length === 0 &&
    !signatureDataUrl;

  async function saveFixedOdometer(confirmFar = false) {
    const parsed = parseOdometerInput(odometerEdit);
    if (!parsed.ok) {
      setOdometerFixTried(true);
      return;
    }
    if (!vehicle) return;
    const mileage = assessMileage({
      entered: parsed.miles,
      lastMileage: vehicle.lastMileage,
      vehicleId: vehicle.id,
      fleetId: vehicle.fleetId,
      units: fleetVehicles.length ? fleetVehicles : [vehicle],
    });
    const confirmKey = `${vehicle.id}:${parsed.miles}`;
    const mileageConfirmedKey =
      confirmFar && roleMayCorrectOdometer(user?.role) ? confirmKey : openDraft.mileageConfirmedKey;
    const allowed = mileageOverrideAllowed(user?.role, mileageConfirmedKey === confirmKey);
    if (mileage.blocked && !allowed && mileage.message) {
      const next: CheckoutDraft = {
        ...openDraft,
        odometer: String(parsed.miles),
        mileageConfirmedKey,
        updatedAt: new Date().toISOString(),
      };
      setDraft(next);
      await saveCheckoutDraft(next);
      setSubmitError(mileage.message);
      return;
    }
    if (allowed) mileageConfirmRef.current = confirmKey;
    const next: CheckoutDraft = {
      ...openDraft,
      odometer: String(parsed.miles),
      mileageConfirmedKey,
      updatedAt: new Date().toISOString(),
    };
    setDraft(next);
    await saveCheckoutDraft(next);
    if (!signatureDataUrl) {
      router.replace(`/checkout/${openDraft.id}`);
      return;
    }
    odometerOverrideRef.current = parsed.miles;
    await handleSubmit();
  }

  async function saveHeaderFix() {
    if (!draft) return;
    setHeaderFixSaving(true);
    setHeaderFixError("");
    try {
      const result = await fixQueuedCheckoutHeader(draft.id, headerFixValues);
      if (result.error) {
        setHeaderFixError(result.error);
        return;
      }
      const dispatcherName = (headerFixValues.dispatcherName ?? draft.dispatcherName).trim();
      dispatcherOverrideRef.current = dispatcherName;
      const next: CheckoutDraft = {
        ...draft,
        dispatcherName,
        make: (headerFixValues.make ?? draft.make).trim() || draft.make,
        model: (headerFixValues.model ?? draft.model).trim() || draft.model,
        year: String(headerFixValues.year ?? draft.year).trim() || draft.year,
        unitNumber: (headerFixValues.unitNumber ?? draft.unitNumber)?.trim() || draft.unitNumber,
        updatedAt: new Date().toISOString(),
      };
      setDraft(next);
      const queued = (await listCheckoutOutbox().catch(() => [])).some((item) => item.draftId === draft.id);
      if (queued) {
        await retryCheckoutOutbox();
        const stillQueued = (await listCheckoutOutbox().catch(() => [])).some(
          (item) => item.draftId === draft.id
        );
        if (!stillQueued) {
          setSavedOnPhone(false);
          setSubmitError("");
          router.push("/my-checks");
          return;
        }
        setSavedOnPhone(true);
        setSubmitError("Trying again. Stay on this page until it says Sent.");
        return;
      }
      setSavedOnPhone(false);
      await handleSubmit();
    } catch (err) {
      setHeaderFixError(err instanceof Error ? err.message : "Could not save this check.");
    } finally {
      setHeaderFixSaving(false);
    }
  }

  if (savedOnPhone && !completed) {
    const needsSignIn = submitError.includes("Sign in first");
    const storageDown = isPhotoStorageDownMessage(submitError);
    const needsFix = !storageDown && (isDriverFixableOutboxError(submitError) || headerFixFields.length > 0);
    return (
      <div className="min-h-screen bg-gray-50">
        <AppHeader title={needsFix ? "Not sent" : "Didn't finish uploading"} backHref="/dashboard" />
        <div className="max-w-lg mx-auto px-4 py-8 space-y-4">
          <div className="rounded-2xl border-2 border-amber-500 bg-amber-50 px-4 py-4 text-amber-950 space-y-3">
            <h2 className="text-xl font-bold">
              {needsFix ? "Not sent" : storageDown ? "Saved on this phone" : "This check did not finish uploading"}
            </h2>
            <p className="text-sm">
              {driverUnitWithPlate(vehicle.unitNumber, vehicle.plate)} — {draft.year} {draft.make}{" "}
              {draft.model}
            </p>
            <p className="text-sm leading-relaxed">
              {storageDown
                ? PHOTO_STORAGE_DRIVER_COPY
                : needsSignIn
                  ? "It is still on this phone. Sign in, then retry. That will not create a second report."
                  : "It is still on this phone, including any photos that are still waiting. Retry will not create a second report."}
            </p>
            {submitError && !storageDown && <p className="text-sm font-medium">{submitError}</p>}
            {needsFix && headerFixFields.length > 0 && (
              <FailedCheckHeaderFix
                fields={headerFixFields}
                values={headerFixValues}
                error={headerFixError}
                saving={headerFixSaving}
                onChange={(field, value) =>
                  setHeaderFixValues((prev) => ({ ...prev, [field]: value }))
                }
                onSave={() => void saveHeaderFix()}
              />
            )}
            {needsFix && headerFixFields.length === 0 && (
              <Button
                size="lg"
                className="w-full"
                type="button"
                onClick={() => {
                  setSavedOnPhone(false);
                  if (!odometerProblem) return;
                  router.replace(`/checkout/${draft.id}?focus=odometer`);
                  window.setTimeout(() => {
                    document.getElementById("odometer-fix")?.scrollIntoView({ behavior: "smooth", block: "center" });
                  }, 50);
                }}
              >
                Fix this check
              </Button>
            )}
            <Button size="lg" className="w-full" onClick={() => void handleSubmit()} disabled={submitting}>
              {submitting ? "Retrying…" : "Retry"}
            </Button>
            {!confirmDiscard ? (
              <Button
                size="lg"
                variant="secondary"
                className="w-full"
                type="button"
                onClick={() => setConfirmDiscard(true)}
              >
                Discard
              </Button>
            ) : (
              <div className="space-y-2 rounded-xl border border-red-200 bg-white p-3">
                <p className="text-sm">
                  Discard this unsent check? Photos on this phone will be lost, and any office
                  copy that was never sent will be archived.
                </p>
                <Button
                  size="lg"
                  className="w-full"
                  type="button"
                  onClick={() => {
                    void discardDriverUnsentCheck({
                      draftId: draft.id,
                      serverReportId: draft.serverReportId,
                    })
                      .then(() => router.push("/my-checks"))
                      .catch((err: Error) => setSubmitError(err.message || "Could not discard this check."));
                  }}
                >
                  Yes, discard this check
                </Button>
                <Button
                  size="lg"
                  variant="secondary"
                  className="w-full"
                  type="button"
                  onClick={() => setConfirmDiscard(false)}
                >
                  Keep check
                </Button>
              </div>
            )}
          </div>
          <Button size="lg" variant="secondary" className="w-full" onClick={() => router.push("/checkout")}>
            Start a new check
          </Button>
          <Button size="lg" variant="secondary" className="w-full" onClick={() => router.push("/my-checks")}>
            My recent checks
          </Button>
        </div>
      </div>
    );
  }

  if (completed) {
    return (
      <div className="min-h-screen bg-gray-50">
        <AppHeader
          title={completed.type === "check_in" ? "Return complete" : "Checkout complete"}
          backHref="/dashboard"
        />
        <div className="max-w-lg mx-auto px-4 py-12 text-center space-y-5">
          <div className="bg-green-100 rounded-full p-6 inline-flex">
            <Check className="h-12 w-12 text-green-600" />
          </div>
          <h2 className="text-2xl font-bold text-gray-900">Submitted</h2>
          <BillingHandoffBanner
            action={handoff.action || readStoredBillingHandoff().action}
            switchStep={handoff.switchStep || readStoredBillingHandoff().switchStep}
          />
          {handoffNotice ? <p className="text-sm font-semibold text-sky-900">{handoffNotice}</p> : null}
          <p className="text-gray-600">
            {driverUnitWithPlate(completed.unitNumber, completed.plate)} — {completed.year}{" "}
            {completed.make} {completed.model}
          </p>
          <p className="text-sm text-gray-500">
            Sent {formatCheckoutTime(completed.sentAt || completed.completedAt)}. Office has
            this check. Slack is only a copy.
          </p>
          <div className="space-y-3 pt-2">
            <Button
              size="xl"
              className="w-full"
              onClick={() =>
                downloadCheckoutReportFile(completed, {
                  companyName: company?.name,
                  plate: completed.plate ?? vehicle.plate,
                })
              }
            >
              Download PDF for Slack
            </Button>
            {handoffReturnUrl ? (
              <Button
                size="lg"
                className="w-full"
                onClick={() => window.location.assign(handoffReturnUrl)}
              >
                Return to Driver Portal
              </Button>
            ) : null}
            <Button
              size="lg"
              className="w-full"
              onClick={() => router.push("/checkout")}
            >
              Start another report
            </Button>
            <Button
              size="lg"
              variant="secondary"
              className="w-full"
              onClick={() => router.push("/dashboard")}
            >
              Back to dashboard
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (needsUnitConfirm) {
    const prompt = unitConfirmPrompt({
      year: draft.year || vehicle.year,
      make: draft.make || vehicle.make,
      model: draft.model || vehicle.model,
      unitNumber: vehicle.unitNumber,
      plate: vehicle.plate,
    });
    return (
      <div className="min-h-screen bg-gray-50">
        <AppHeader title="Confirm the unit" backHref={`/checkout?draft=${encodeURIComponent(openDraft.id)}`} />
        <div className="max-w-lg mx-auto px-4 py-6 space-y-4">
          <div className="rounded-2xl border-2 border-gray-300 bg-white p-4 space-y-4">
            <p className="text-lg font-semibold text-gray-900">{prompt}</p>
            {referencePhoto ? (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={referencePhoto}
                alt={`Reference photo of ${driverUnitLabel(vehicle.unitNumber)}`}
                className="w-full max-h-72 rounded-xl border border-gray-200 object-cover"
                onError={(event) => {
                  event.currentTarget.style.display = "none";
                }}
              />
            ) : null}
            <Button
              size="xl"
              className="w-full"
              type="button"
              onClick={() => {
                const next: CheckoutDraft = {
                  ...openDraft,
                  confirmedVehicleId: vehicle.id,
                  updatedAt: new Date().toISOString(),
                };
                setDraft(next);
                void saveCheckoutDraft(next);
              }}
            >
              Yes
            </Button>
            <Button
              size="lg"
              variant="secondary"
              className="w-full"
              type="button"
              onClick={() => router.push(`/checkout?draft=${encodeURIComponent(openDraft.id)}`)}
            >
              Pick a different unit
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`min-h-screen bg-gray-50 flex flex-col ${
        phase === "photos" ? "checkout-photos-phase" : ""
      }`}
    >
      <AppHeader
        title={`${checkoutTypeLabel(draft.type)} · ${driverUnitWithPlate(vehicle.unitNumber, vehicle.plate)}`}
        backHref="/checkout"
      />
      {!user && <CheckoutAccountBanner />}
      <div className="checkout-photos-content max-w-lg mx-auto px-4 py-4 flex-1 w-full space-y-4">
        <BillingHandoffBanner
          action={handoff.action || readStoredBillingHandoff().action}
          switchStep={handoff.switchStep || readStoredBillingHandoff().switchStep}
          driverName={draft.driverName || user?.name}
        />
        <div className="checkout-unit-card bg-white rounded-2xl border border-gray-200 p-4 text-sm space-y-1">
          <p className="font-semibold text-gray-900">
            {company?.name ?? "Company"} · {driverUnitLabel(vehicle.unitNumber)}
            {vehicle.plate ? ` · plate ${vehicle.plate}` : ""}
          </p>
          <p className="text-gray-600">
            {draft.year} {draft.make} {draft.model} ·{" "}
            {odometerLabel(draft.odometer)}
          </p>
          <p className="text-gray-500">
            Date {formatDateOnly(new Date().toISOString())}{" "}
            · {draft.driverName || user?.name || "Driver"}
            {draft.dispatcherName.trim() ? ` · Dispatcher ${draft.dispatcherName}` : ""}
          </p>
          <p className="text-gray-500">
            {driverUnitLabel(vehicle.unitNumber)}
            {usesClover && cloverSerialOf(inspectionForm)
              ? ` · ${CLOVER_SERIAL_LABEL} ${cloverSerialOf(inspectionForm)}`
              : ""}
          </p>
          <p className="text-xs text-gray-500">
            {powertrain === "ev" ? "EV — oil/fuel N/A" : "Gas — oil/fuel required"}
          </p>
        </div>

        {showOdometerFix && (
          <section id="odometer-fix" className="bg-white rounded-2xl border-2 border-amber-500 p-4 space-y-3">
            <h3 className="text-base font-bold text-gray-900">Odometer</h3>
            <p className="text-sm text-gray-700">
              Enter the whole mileage from the dash. This sends the same check again and does not create a second report.
            </p>
              <Input
              id="odometer-fix-input"
              label={returning ? "Closing Odometer" : "Odometer start"}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              autoFocus
              value={odometerEdit}
              onChange={(e) => setOdometerEdit(e.target.value)}
              error={odometerStartError(odometerEdit, odometerFixTried)}
            />
            {fixMileage?.blocked && fixMileage.message && (
              <div role="alert" className="rounded-xl border-2 border-red-600 bg-red-50 px-3 py-3 text-sm text-red-900 space-y-3">
                <p className="font-semibold">{fixMileage.message}</p>
                <div className="flex flex-col gap-2">
                  {fixMileage.suggestion && (
                    <button
                      type="button"
                      className="min-h-[48px] rounded-xl bg-red-700 px-4 font-semibold text-white"
                      onClick={() =>
                        router.push(
                          `/checkout?draft=${encodeURIComponent(openDraft.id)}&unit=${encodeURIComponent(fixMileage.suggestion!.id)}`
                        )
                      }
                    >
                      Switch to {fixMileage.suggestion.label}
                    </button>
                  )}
                  <button
                    type="button"
                    className="min-h-[48px] rounded-xl border-2 border-red-700 bg-white px-4 font-semibold text-red-900"
                    onClick={() => document.getElementById("odometer-fix-input")?.focus()}
                  >
                    Fix the reading
                  </button>
                  {roleMayCorrectOdometer(user?.role) && (
                    <button
                      type="button"
                      className="min-h-[48px] rounded-xl border-2 border-red-700 bg-white px-4 font-semibold text-red-900"
                      onClick={() => void saveFixedOdometer(true)}
                    >
                      Yes, this mileage is right
                    </button>
                  )}
                </div>
              </div>
            )}
            <Button
              size="lg"
              className="w-full"
              type="button"
              onClick={() => void saveFixedOdometer()}
              disabled={submitting || Boolean(fixMileage?.blocked)}
            >
              {submitting ? "Sending…" : signatureDataUrl ? "Save and send" : "Save odometer"}
            </Button>
          </section>
        )}

        {!returning && (
        <div className="checkout-phase-tabs flex gap-2">
          <Button
            type="button"
            size="sm"
            variant={phase === "inspect" ? "primary" : "secondary"}
            onClick={() => setPhase("inspect")}
          >
            1. Precheck
          </Button>
          <Button
            type="button"
            size="sm"
            variant={phase === "photos" ? "primary" : "secondary"}
            onClick={tryContinueToPhotos}
            disabled={redPark}
          >
            2. Photos
          </Button>
          <Button
            type="button"
            size="sm"
            variant={phase === "review" ? "primary" : "secondary"}
            onClick={() => {
              if (redPark) {
                if (canSubmit) setPhase("review");
                else setPhase("inspect");
                return;
              }
              if (blockers.length) {
                jumpToBlocker(blockers[0]);
                return;
              }
              setPhase("review");
            }}
          >
            3. Review
          </Button>
        </div>
        )}

        {phase === "review" ? (
          <div className="bg-white rounded-2xl border border-gray-200 p-4 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-gray-900">Review before submit</h3>
                <p className="text-sm text-gray-600">
                  Check the header, precheck, photos, and signature. Nothing is sent until you submit.
                </p>
              </div>
            </div>
            <section className="space-y-1 text-sm">
              <div className="flex items-center justify-between">
                <h4 className="font-semibold">Header</h4>
                <button
                  type="button"
                  className="text-sm font-semibold text-brand-700 underline"
                  onClick={() => router.push(`/checkout?draft=${draft.id}`)}
                >
                  Edit
                </button>
              </div>
              <p>{company?.name ?? "Company"} · {driverUnitWithPlate(vehicle.unitNumber, vehicle.plate)}</p>
              <p>{draft.year} {draft.make} {draft.model} · {odometerLabel(draft.odometer)}</p>
              <p>
                {checkoutTypeLabel(draft.type)} · {draft.driverName || user?.name || "Driver"}
                {draft.dispatcherName.trim() ? ` · Dispatcher ${draft.dispatcherName}` : ""}
              </p>
              <p>
                {formatDateOnly(new Date().toISOString())}
                {usesClover && cloverSerialOf(inspectionForm) ? ` · ${CLOVER_SERIAL_LABEL} ${cloverSerialOf(inspectionForm)}` : ""}
              </p>
            </section>
            {!returning && (
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="font-semibold text-sm">Precheck, tread, damage, flags</h4>
                <button type="button" className="text-sm font-semibold text-brand-700 underline" onClick={() => setPhase("inspect")}>
                  Edit
                </button>
              </div>
              <InspectionFormSummary
                form={inspectionForm}
                driverName={draft.driverName || user?.name}
                showClover={usesClover}
                hideResult
              />
            </section>
            )}
            {photosNeeded && (
              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="font-semibold text-sm">Photos</h4>
                  <button type="button" className="text-sm font-semibold text-brand-700 underline" onClick={() => setPhase("photos")}>
                    Edit
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {steps.map((step) => (
                    <div key={step.angle} className="space-y-1">
                      {photos[step.angle] ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={photos[step.angle]} alt={step.label} className="h-20 w-full object-cover rounded-lg border border-gray-200" />
                      ) : (
                        <div className="h-20 rounded-lg border border-dashed border-gray-300 bg-gray-50" />
                      )}
                      <p className="text-[11px] text-gray-600 leading-tight">
                        {step.label}
                        {photoFlags[step.angle]?.flaggedDamage
                          ? `: ${photoFlags[step.angle]?.damageNote?.trim() || "damage"}`
                          : ""}
                      </p>
                    </div>
                  ))}
                </div>
              </section>
            )}
            {!returning && (
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="font-semibold text-sm">Signature</h4>
                <button
                  type="button"
                  className="text-sm font-semibold text-brand-700 underline"
                  onClick={() => setPhase(redPark ? "inspect" : "photos")}
                >
                  Edit
                </button>
              </div>
              {signatureDataUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={signatureDataUrl} alt={`Signature of ${draft.driverName || user?.name || "driver"}`} className="h-24 w-full object-contain bg-gray-50 rounded-lg border border-gray-200" />
              ) : (
                <p className="text-sm text-red-600">Signature is missing.</p>
              )}
            </section>
            )}
            {submitting && (
              <div>
                <div className="flex justify-between text-sm text-gray-700 mb-1">
                  <span>{uploadProgress || "Uploading"}</span>
                  <span>{uploadPercent}%</span>
                </div>
                <div className="h-3 w-full rounded-full bg-gray-200 overflow-hidden">
                  <div className="h-full bg-accent transition-all" style={{ width: `${uploadPercent}%` }} />
                </div>
                <p className="text-xs text-gray-500 mt-1">{uploadEstimate}</p>
              </div>
            )}
            {submitError && <p className="text-sm text-red-600 font-medium">{submitError}</p>}
            <CheckoutMissingList blockers={blockers} onJump={jumpToBlocker} />
            <Button size="xl" className="w-full" onClick={handleSubmit} disabled={submitting || !canSubmit}>
              {submitting
                ? uploadProgress || "Submitting…"
                : !canSubmit
                  ? blockerButtonLabel(blockers)
                  : draft.type === "check_in"
                    ? "Submit Return"
                    : "Submit checkout"}
            </Button>
          </div>
        ) : phase === "inspect" ? (
          <div className="bg-white rounded-2xl border border-gray-200 p-4 space-y-4">
            <div>
              <h3 className="text-base font-bold text-gray-900">Precheck</h3>
              <p className="text-sm text-gray-600">
                About a minute. If the vehicle is OK to drive, continue to the photo
                walkaround. Tire tread is answered on this form, not as its own
                photo. A red precheck parks the vehicle and skips photos.
              </p>
            </div>
            <InspectionFormFields
              form={inspectionForm}
              powertrain={powertrain}
              unitNumber={vehicle.unitNumber}
              driverName={draft.driverName || user?.name}
              onChange={setInspectionForm}
              showErrors={showPrecheckErrors}
              showClover={usesClover}
            />
            {redPark && inspectionValid.ok ? (
              <div className="space-y-3">
                <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
                  Park it. Photos are blocked. Sign below so Office gets the
                  repairs flag.
                </div>
                <div>
                  <h3 className="text-base font-bold text-gray-900">
                    Driver signature
                  </h3>
                  <p className="text-xs text-gray-500 mt-1">
                    Signing as {draft.driverName || user?.name || "the signed-in driver"}
                  </p>
                </div>
                <SignaturePad
                  value={signatureDataUrl || undefined}
                  onSignature={(dataUrl) => {
                    setSignatureDataUrl(dataUrl);
                    setSignedAt(dataUrl ? new Date().toISOString() : "");
                  }}
                />
                {submitError && (
                  <p className="text-sm text-red-600 font-medium">{submitError}</p>
                )}
                <CheckoutMissingList blockers={blockers} onJump={jumpToBlocker} />
                <Button
                  size="xl"
                  className="w-full"
                  onClick={() => setPhase("review")}
                  disabled={!canSubmit}
                >
                  {!signatureDataUrl
                    ? "Sign above to review the park-it report"
                    : "Review park-it report"}
                </Button>
              </div>
            ) : (
              <Button
                size="xl"
                className="w-full"
                onClick={tryContinueToPhotos}
              >
                {canContinueToPhotos(inspectionForm, powertrain, inspectionOptions)
                  ? "Continue to photo walkaround"
                  : "Continue — fill required fields"}
              </Button>
            )}
          </div>
        ) : (
          <>
        {unitHold && (
          <div id="unit-sticker" role="alert" className="rounded-xl border-2 border-red-600 bg-red-50 px-3 py-3 text-sm text-red-900 space-y-3">
            <p className="font-semibold">{unitHold}</p>
            {openDraft.unitRead?.status === "mismatch" && !openDraft.unitRead.overridden && !unitReading && (
              <div className="flex flex-col gap-2">
                {(() => {
                  const seen = openDraft.unitRead?.unit;
                  const match = seen ? fleetVehicles.find((item) => unitKey(item.unitNumber) === seen && item.id !== vehicle.id) : undefined;
                  return match ? (
                    <button
                      type="button"
                      className="min-h-[48px] rounded-xl bg-red-700 px-4 font-semibold text-white"
                      onClick={() => {
                        const next: CheckoutDraft = {
                          ...openDraft,
                          vehicleId: match.id,
                          unitNumber: match.unitNumber,
                          plate: match.plate,
                          year: String(match.year),
                          make: match.make,
                          model: match.model,
                          confirmedVehicleId: match.id,
                          unitRead: openDraft.unitRead ? { ...openDraft.unitRead, status: "match", overridden: false } : openDraft.unitRead,
                          updatedAt: new Date().toISOString(),
                        };
                        setVehicle(match);
                        setDraft(next);
                        void saveCheckoutDraft(next);
                      }}
                    >
                      Switch to {driverUnitLabel(match.unitNumber)}
                    </button>
                  ) : null;
                })()}
                <button
                  type="button"
                  className="min-h-[48px] rounded-xl border-2 border-red-700 bg-white px-4 font-semibold text-red-900"
                  onClick={() => {
                    const angle = openDraft.unitRead?.angle;
                    if (!angle) return;
                    setPhotos((prev) => {
                      const next = { ...prev };
                      delete next[angle];
                      return next;
                    });
                    setDraft((prev) => (prev ? { ...prev, unitRead: undefined, updatedAt: new Date().toISOString() } : prev));
                    setPhotoJump((prev) => ({ angle, seq: (prev?.seq ?? 0) + 1 }));
                  }}
                >
                  Retake the photo
                </button>
                <button
                  type="button"
                  className="min-h-[48px] rounded-xl border-2 border-red-700 bg-white px-4 font-semibold text-red-900"
                  onClick={() => {
                    setDraft((prev) => {
                      if (!prev?.unitRead) return prev;
                      const next = {
                        ...prev,
                        unitRead: { ...prev.unitRead, overridden: true },
                        updatedAt: new Date().toISOString(),
                      };
                      void saveCheckoutDraft(next);
                      return next;
                    });
                  }}
                >
                  This is the right unit
                </button>
              </div>
            )}
          </div>
        )}
        <GuidedPhotoCapture
          photos={photos}
          photoFlags={photoFlags}
          driverName={draft.driverName || user?.name}
          odometer={draft.odometer}
          prior={priorPhotos}
          knownDamage={knownDamage}
          onKnownDamageAnswer={(angle, knownDamageId, knownDamageAnswer) => {
            setPhotoFlags((prev) => ({
              ...prev,
              [angle]: {
                ...prev[angle],
                flaggedDamage: knownDamageAnswer === "new" ? true : prev[angle]?.flaggedDamage ?? false,
                knownDamageId,
                knownDamageAnswer,
                knownDamageAnsweredAt: new Date().toISOString(),
              },
            }));
          }}
          steps={returning ? steps.filter((step) => step.required) : steps}
          testingBrowseMode={canSkipPhotosForTesting()}
          testingFinishLabel={returning ? "Finish preview → Submit" : "Finish preview → Sign"}
          allCompleteMessage={
            returning
              ? "Dash photo accepted — add optional extras or notes, then submit."
              : "All photos accepted — sign below, then submit."
          }
          onAccept={(angle, url) => {
            setPhotos((prev) => ({ ...prev, [angle]: url }));
            if (!isUnitStickerAngle(angle)) return;
            const current = openDraft.unitRead;
            const retake = current?.status === "mismatch" && current.angle === angle && !current.overridden;
            if (current && !retake) return;
            setUnitReading(true);
            void (async () => {
              try {
                const small = await compressImage(url, 768, 0.62).catch(() => url);
                const result = await readUnitStickerPhoto(small);
                if ("skipped" in result) {
                  setDraft((prev) => {
                    if (!prev) return prev;
                    const next = { ...prev, unitRead: { angle, status: "skipped" as const }, updatedAt: new Date().toISOString() };
                    void saveCheckoutDraft(next);
                    return next;
                  });
                  return;
                }
                const judgment = judgeUnitSticker(vehicle.unitNumber || openDraft.unitNumber, result.unit, result.confidence);
                const unitRead: CheckoutDraft["unitRead"] =
                  judgment.kind === "mismatch"
                    ? { angle, status: "mismatch", unit: judgment.unit, confidence: result.confidence, costUsd: result.costUsd }
                    : judgment.kind === "match"
                      ? { angle, status: "match", unit: judgment.unit, confidence: result.confidence, costUsd: result.costUsd }
                      : { angle, status: "skipped", confidence: result.confidence, costUsd: result.costUsd };
                setDraft((prev) => {
                  if (!prev) return prev;
                  const next = { ...prev, unitRead, updatedAt: new Date().toISOString() };
                  void saveCheckoutDraft(next);
                  return next;
                });
              } catch {
                setDraft((prev) =>
                  prev ? { ...prev, unitRead: { angle, status: "skipped" }, updatedAt: new Date().toISOString() } : prev
                );
              } finally {
                setUnitReading(false);
              }
            })();
          }}
          closeUpSlots={precheckSlots}
          jumpTo={photoJump}
          onDamageSpot={(angle, damageSpot) => {
            setPhotoFlags((prev) => ({
              ...prev,
              [angle]: { ...prev[angle], flaggedDamage: prev[angle]?.flaggedDamage ?? false, damageSpot },
            }));
          }}
          onCloseUp={(angle, url) => {
            setPhotos((prev) => {
              const next = { ...prev };
              if (url) next[closeUpAngle(angle)] = url;
              else delete next[closeUpAngle(angle)];
              return next;
            });
          }}
          onClear={(angle) => {
            if (openDraft.unitRead?.angle === angle && openDraft.unitRead.status === "mismatch") {
              setDraft((prev) => (prev ? { ...prev, unitRead: undefined, updatedAt: new Date().toISOString() } : prev));
              setUnitReading(false);
            }
            setPhotos((prev) => {
              const next = { ...prev };
              delete next[angle];
              // Retaking the walkaround photo drops its close-up too.
              delete next[closeUpAngle(angle)];
              return next;
            });
            setPhotoFlags((prev) => {
              const next = { ...prev };
              delete next[angle];
              return next;
            });
          }}
          onFlagDamage={(angle, flaggedDamage) => {
            setPhotoFlags((prev) => ({
              ...prev,
              [angle]: {
                ...prev[angle],
                flaggedDamage,
                damageNote: flaggedDamage ? prev[angle]?.damageNote : undefined,
              },
            }));
          }}
          onDamageNote={(angle, damageNote) => {
            setPhotoFlags((prev) => ({
              ...prev,
              [angle]: {
                ...prev[angle],
                flaggedDamage: true,
                damageNote,
              },
            }));
          }}
          onQualityNote={(angle, qualityNote) => {
            setPhotoFlags((prev) => ({
              ...prev,
              [angle]: {
                ...prev[angle],
                flaggedDamage: prev[angle]?.flaggedDamage ?? false,
                qualityNote,
              },
            }));
          }}
          onQualityOverride={(angle, qualityOverride, qualityOverrideReason) => {
            setPhotoFlags((prev) => ({
              ...prev,
              [angle]: {
                ...prev[angle],
                flaggedDamage: prev[angle]?.flaggedDamage ?? false,
                qualityOverride,
                qualityOverrideReason,
              },
            }));
          }}
          onAllComplete={() => setPhotosReady(true)}
        />

        {canSkipPhotosForTesting() && !allFilled && (
          <Button
            type="button"
            variant="outline"
            size="md"
            className="checkout-photos-testing-extra w-full"
            onClick={() => {
              const filled: Partial<Record<PhotoAngle, string>> = {};
              for (const step of required) {
                filled[step.angle] = PHOTO_EXAMPLE_PATHS[step.angle];
              }
              setPhotos(filled);
              setPhotosReady(true);
            }}
          >
            Fill example photos (testing)
          </Button>
        )}

        {returning && photosFilled && (
          <div className="bg-white rounded-2xl border border-gray-200 p-4 space-y-4">
            <div>
              <h3 className="text-base font-bold text-gray-900">Notes (optional)</h3>
              <textarea
                value={inspectionForm.additionalComments ?? ""}
                onChange={(e) =>
                  setInspectionForm((prev) => ({ ...prev, additionalComments: e.target.value }))
                }
                rows={3}
                className="mt-2 w-full rounded-xl border-2 border-gray-300 px-4 py-3 text-base"
                placeholder="Anything Office should know"
              />
            </div>
            <div className="space-y-3">
              <h3 className="text-base font-bold text-gray-900">Extra photos (optional)</h3>
              <p className="text-sm text-gray-600">
                Add a photo if you want to note something. The full walkaround is not required.
              </p>
              {steps
                .filter((step) => !step.required && photos[step.angle])
                .map((step) => (
                  <PhotoCapture
                    key={step.angle}
                    label={step.label}
                    hint="Optional"
                    value={photos[step.angle]}
                    onCapture={(url) => setPhotos((prev) => ({ ...prev, [step.angle]: url }))}
                  />
                ))}
              {(() => {
                const nextExtra = steps.find((step) => !step.required && !photos[step.angle]);
                if (!nextExtra) return null;
                return (
                  <PhotoCapture
                    label="Add extra photo"
                    hint="Optional"
                    onCapture={(url) => setPhotos((prev) => ({ ...prev, [nextExtra.angle]: url }))}
                  />
                );
              })()}
            </div>
          </div>
        )}

        {!returning && photosFilled && (
          <div data-signature-pad className="checkout-photos-signature bg-white rounded-2xl border border-gray-200 p-4 space-y-3">
            <div>
              <h3 className="text-base font-bold text-gray-900">
                Driver signature
              </h3>
              <p className="text-sm text-gray-600">
                Required. Sign with your finger, then submit. Office sees this
                on the report and PDF.
              </p>
              <p className="text-xs text-gray-500 mt-1">
                Signing as {draft.driverName || user?.name || "the signed-in driver"}
              </p>
            </div>
            <SignaturePad
              value={signatureDataUrl || undefined}
              onSignature={(dataUrl) => {
                setSignatureDataUrl(dataUrl);
                setSignedAt(dataUrl ? new Date().toISOString() : "");
              }}
            />
          </div>
        )}

        {submitError && (
          <p className="text-sm text-red-600 font-medium">{submitError}</p>
        )}

        {photosFilled && <CheckoutMissingList blockers={blockers} onJump={jumpToBlocker} />}

        <div className="photo-step-submit-dock sticky bottom-0 -mx-4 px-4 pt-3 pb-6 safe-bottom bg-gray-50/95 border-t border-gray-200">
          <Button
            size="xl"
            className="w-full photo-step-submit-btn"
            onClick={() => (returning ? void handleSubmit() : setPhase("review"))}
            disabled={submitting || !canSubmit}
          >
            {returning
              ? submitting
                ? uploadProgress || "Submitting…"
                : canSubmit
                  ? "Submit Return"
                  : blockerButtonLabel(blockers)
              : redPark && inspectionValid.ok
                ? "Park it — go back to Precheck to sign"
                : canSubmit
                  ? "Review report"
                  : blockerButtonLabel(blockers)}
          </Button>
        </div>
          </>
        )}
      </div>
    </div>
  );
}

export default function CheckoutCapturePageWithSearch() {
  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center min-h-screen">
          <div className="animate-pulse text-brand-600">Loading...</div>
        </div>
      }
    >
      <CheckoutCapturePage />
    </Suspense>
  );
}
