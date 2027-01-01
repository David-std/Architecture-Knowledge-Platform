"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { akp } from "../../../lib/api";
import { errorCode } from "../../../lib/settings";

const UUID = /^[0-9a-f-]{36}$/iu;

export async function saveRetrievalSettings(form: FormData): Promise<void> {
  const vaultId = String(form.get("vaultId") ?? "");
  if (!UUID.test(vaultId)) throw new Error("VAULT_ID_INVALID");
  let code = "SAVED";
  const key = (name: string) => String(form.get(name) ?? "").trim();
  const apiKeys = {
    ...(key("embeddingKey") ? { embedding: key("embeddingKey") } : {}),
    ...(key("rerankKey") ? { rerank: key("rerankKey") } : {}),
  };
  try {
    const saved = await akp<{ reindexRequired?: boolean }>(
      `/v1/vaults/${encodeURIComponent(vaultId)}/retrieval-settings`,
      {
        method: "PUT",
        // Built by the settings form; the API validates it.
        body: JSON.stringify({
          ...JSON.parse(String(form.get("settings") ?? "{}")),
          ...(Object.keys(apiKeys).length ? { apiKeys } : {}),
        }),
      },
    );
    if (saved.reindexRequired) code = "SAVED_REINDEX_REQUIRED";
  } catch (error) {
    code = errorCode(error);
  }
  const base = `/knowledge-bases/${encodeURIComponent(vaultId)}`;
  revalidatePath(base);
  redirect(`${base}?tab=settings&result=${encodeURIComponent(code)}`);
}

/** A reviewer's screening decision for one document's current revision. */
export async function overrideScreening(form: FormData): Promise<void> {
  const vaultId = String(form.get("vaultId") ?? "");
  const documentId = String(form.get("documentId") ?? "");
  if (!UUID.test(vaultId) || !UUID.test(documentId))
    throw new Error("SCREENING_TARGET_INVALID");
  let code = "OVERRIDE_SAVED";
  try {
    await akp(
      `/v1/documents/${encodeURIComponent(documentId)}/screening-override`,
      {
        method: "POST",
        body: JSON.stringify({
          outcome: String(form.get("outcome") ?? ""),
          note: String(form.get("note") ?? "").trim(),
        }),
      },
    );
  } catch (error) {
    code = errorCode(error);
  }
  const base = `/knowledge-bases/${encodeURIComponent(vaultId)}`;
  revalidatePath(base);
  redirect(`${base}?tab=security&result=${encodeURIComponent(code)}`);
}

/** Rebuilds the knowledge base's indexes, with its current embedding model. */
export async function reindexVault(form: FormData): Promise<void> {
  const vaultId = String(form.get("vaultId") ?? "");
  const spaceId = String(form.get("spaceId") ?? "");
  if (!UUID.test(vaultId) || !UUID.test(spaceId))
    throw new Error("VAULT_ID_INVALID");
  let code = "REINDEX_STARTED";
  try {
    await akp("/v1/reindex", {
      method: "POST",
      // Nothing is lost: search keeps the present index until the new one.
      body: JSON.stringify({
        spaceId,
        vaultId,
        confirm: "REBUILD_DERIVED_PROJECTIONS",
      }),
    });
  } catch (error) {
    code = errorCode(error);
  }
  const base = `/knowledge-bases/${encodeURIComponent(vaultId)}`;
  revalidatePath(base);
  redirect(`${base}?tab=settings&result=${encodeURIComponent(code)}`);
}
