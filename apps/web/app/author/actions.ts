"use server";
import { unstable_rethrow } from "next/navigation";
import { t } from "../../lib/i18n";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { akp } from "../../lib/api";
import { formText } from "../../lib/form-text";
import type { AuthorActionState } from "./authoring-types";

function required(formData: FormData, name: string): string {
  const value = formText(formData, name).trim();
  if (!value) throw new Error(`AUTHOR_${name.toUpperCase()}_REQUIRED`);
  return value;
}

/** Saved and in the queue of whoever reviews, in one step. */
export async function sendAuthorDocument(
  _previous: AuthorActionState,
  formData: FormData,
): Promise<AuthorActionState> {
  try {
    const spaceId = required(formData, "spaceId");
    const vaultId = required(formData, "vaultId");
    const summary = required(formData, "summary");
    const path = required(formData, "path");
    const reason = required(formData, "reason");
    const content = required(formData, "content");
    const created = await akp<{
      reviewId: string;
      status: string;
      branchName: string;
      headCommit: string;
    }>("/v1/proposals", {
      method: "POST",
      headers: {
        "idempotency-key": `web-author-send-${randomUUID()}`,
      },
      body: JSON.stringify({
        spaceId,
        vaultId,
        summary,
        changes: [{ path, content, reason }],
      }),
    });
    revalidatePath("/reviews");
    return {
      phase: "SUBMITTED",
      reviewId: created.reviewId,
      message: t("Se publicará cuando alguien autorizado lo apruebe."),
    };
  } catch (error) {
    unstable_rethrow(error);
    return {
      phase: "ERROR",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
