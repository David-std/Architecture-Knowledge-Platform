"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { akp } from "../../lib/api";

async function change(formData: FormData, what: "retry" | "cancel") {
  const id = String(formData.get("jobId") ?? "").trim();
  if (!id) throw new Error("JOB_REQUIRED");
  await akp(`/v1/ingest/${encodeURIComponent(id)}/${what}`, {
    method: "POST",
    headers: { "idempotency-key": `web-ingest-${what}-${randomUUID()}` },
  });
  revalidatePath("/jobs");
  revalidatePath(`/jobs/${id}`);
}

/** Puts a job that failed, or was cancelled, back in the queue. */
export async function retryJob(formData: FormData) {
  await change(formData, "retry");
}

/** Stops a job that has not finished. */
export async function cancelJob(formData: FormData) {
  await change(formData, "cancel");
}
