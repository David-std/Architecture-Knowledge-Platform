"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { akp } from "../../../lib/api";
import { errorCode, retrievalSettingsFromForm } from "../../../lib/settings";

const UUID = /^[0-9a-f-]{36}$/iu;

export async function saveRetrievalSettings(form: FormData): Promise<void> {
  const vaultId = String(form.get("vaultId") ?? "");
  if (!UUID.test(vaultId)) throw new Error("VAULT_ID_INVALID");
  let code = "SAVED";
  try {
    await akp(`/v1/vaults/${encodeURIComponent(vaultId)}/retrieval-settings`, {
      method: "PUT",
      body: JSON.stringify(retrievalSettingsFromForm(form)),
    });
  } catch (error) {
    code = errorCode(error);
  }
  const base = `/knowledge-bases/${encodeURIComponent(vaultId)}`;
  revalidatePath(base);
  redirect(`${base}?tab=settings&result=${encodeURIComponent(code)}`);
}
