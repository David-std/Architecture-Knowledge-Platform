"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { akp } from "../../../lib/api";
import { errorCode } from "../../../lib/settings";

const UUID = /^[0-9a-f-]{36}$/iu;

/**
 * Records a human decision on a pending ticket write. The API checks that
 * the signed-in person is a human principal with admin over the vault.
 */
export async function decideTicketWrite(form: FormData): Promise<void> {
  const intentId = String(form.get("intentId") ?? "");
  const vaultId = String(form.get("vaultId") ?? "");
  const decision = String(form.get("decision") ?? "");
  const reason = String(form.get("reason") ?? "").trim();
  if (
    !UUID.test(intentId) ||
    !UUID.test(vaultId) ||
    !["APPROVE", "REJECT"].includes(decision)
  ) {
    throw new Error("TICKET_WRITE_DECISION_INVALID");
  }
  let code = decision === "APPROVE" ? "APPROVED" : "REJECTED";
  try {
    await akp(
      `/v1/ticket-write-back/intents/${encodeURIComponent(intentId)}/decision`,
      {
        method: "POST",
        headers: { "idempotency-key": `web-${randomUUID()}` },
        body: JSON.stringify({
          decision,
          reason: reason || "Decided in the operator console",
        }),
      },
    );
  } catch (error) {
    code = errorCode(error);
  }
  revalidatePath("/admin/ticket-write-back");
  redirect(
    `/admin/ticket-write-back?vaultId=${encodeURIComponent(vaultId)}&result=${encodeURIComponent(code)}`,
  );
}
