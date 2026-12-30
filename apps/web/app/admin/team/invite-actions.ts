"use server";

import { revalidatePath } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import { akp } from "../../../lib/api";
import { organizationRefusal } from "../../../lib/organizations";
import { errorCode } from "../../../lib/settings";

export type InviteState =
  | { phase: "IDLE" }
  | { phase: "INVITED"; email: string; token: string; expiresAt: string }
  | { phase: "FAILED"; message: string };

/** The link is in this answer and nowhere else: AKP keeps only its hash. */
export async function invitePerson(
  _previous: InviteState,
  form: FormData,
): Promise<InviteState> {
  const email = String(form.get("email") ?? "").trim();
  try {
    const invited = await akp<{
      token: string;
      invitation: { expiresAt: string };
    }>("/v1/invitations", {
      method: "POST",
      body: JSON.stringify({
        spaceId: String(form.get("spaceId") ?? ""),
        email,
        role: String(form.get("role") ?? ""),
        bases: form.getAll("privateBase").map((vaultId) => ({
          vaultId: String(vaultId),
          role: String(form.get("role") ?? ""),
        })),
        expiresInDays: Number(form.get("expiresInDays") ?? 7),
      }),
    });
    revalidatePath("/admin/team");
    return {
      phase: "INVITED",
      email,
      token: invited.token,
      expiresAt: invited.invitation.expiresAt,
    };
  } catch (error) {
    unstable_rethrow(error);
    return { phase: "FAILED", message: organizationRefusal(errorCode(error)) };
  }
}

export async function revokeInvitation(form: FormData): Promise<void> {
  let code = "INVITATION_REVOKED";
  try {
    await akp(
      `/v1/invitations/${encodeURIComponent(String(form.get("invitationId") ?? ""))}`,
      { method: "DELETE" },
    );
  } catch (error) {
    code = errorCode(error);
  }
  revalidatePath("/admin/team");
  redirect(`/admin/team?result=${encodeURIComponent(code)}`);
}
