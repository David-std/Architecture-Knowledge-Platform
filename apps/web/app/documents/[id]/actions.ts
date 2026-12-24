"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { akp } from "../../../lib/api";

/** Records that someone read the document and it is still true. */
export async function confirmDocument(formData: FormData) {
  const id = String(formData.get("documentId") ?? "").trim();
  if (!id) throw new Error("DOCUMENT_REQUIRED");
  await akp(`/v1/knowledge/${encodeURIComponent(id)}/verify`, {
    method: "POST",
    headers: { "idempotency-key": `web-document-verify-${randomUUID()}` },
    body: JSON.stringify({}),
  });
  revalidatePath(`/documents/${id}`);
}
