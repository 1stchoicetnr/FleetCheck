import { after } from "next/server";
import { notifyPhotoStorageDown } from "../photo-storage-alert";

/** Tell Ashley once. `after` keeps the upload response from waiting on Slack. */
export function schedulePhotoStorageAlert(reason: string): void {
  const job = () =>
    notifyPhotoStorageDown(reason).catch(() => {
      console.error("[photos] could not send the storage alert");
    });
  try {
    after(job);
  } catch {
    void job();
  }
}
