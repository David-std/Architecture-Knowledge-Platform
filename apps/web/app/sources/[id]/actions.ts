"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { akp } from "../../../lib/api";
import { errorCode } from "../../../lib/settings";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** A reviewer's knowledge kinds for the source's current revision. */
export async function decideClassification(form: FormData): Promise<void> {
  const sourceId = String(form.get("sourceId") ?? "");
  if (!UUID.test(sourceId)) throw new Error("SOURCE_ID_INVALID");
  const kinds = form.getAll("kinds").map(String);
  let code = "CLASSIFICATION_SAVED";
  try {
    await akp(
      `/v1/sources/${encodeURIComponent(sourceId)}/classification-decision`,
      {
        method: "POST",
        body: JSON.stringify({
          kinds,
          note: String(form.get("note") ?? "").trim(),
        }),
      },
    );
  } catch (error) {
    code = errorCode(error);
  }
  const page = `/sources/${encodeURIComponent(sourceId)}`;
  revalidatePath(page);
  redirect(`${page}?result=${encodeURIComponent(code)}#clasificacion`);
}
