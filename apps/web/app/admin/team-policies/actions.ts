"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { akp } from "../../../lib/api";
import { errorCode } from "../../../lib/settings";
import { teamPolicyFromForm } from "../../../lib/team-policies";

function done(form: FormData, code: string): never {
  revalidatePath("/admin/team-policies");
  redirect(
    `/admin/team-policies?vaultId=${encodeURIComponent(String(form.get("vaultId") ?? ""))}&result=${encodeURIComponent(code)}`,
  );
}

/** Stores one decision; the API checks admin scope and audits the change. */
export async function saveTeamPolicy(form: FormData): Promise<void> {
  const rule = teamPolicyFromForm(form);
  let code = "SAVED";
  try {
    await akp("/v1/team-policies", {
      method: "PUT",
      body: JSON.stringify({
        ...rule,
        decision: String(form.get("decision") ?? ""),
        ...(form.get("acknowledgeRisk") === "yes"
          ? { acknowledgeRisk: true }
          : {}),
      }),
    });
  } catch (error) {
    code = errorCode(error);
  }
  done(form, code);
}

/** Removes one stored rule, so the vault rule or the default applies. */
export async function resetTeamPolicy(form: FormData): Promise<void> {
  const rule = teamPolicyFromForm(form);
  const query = new URLSearchParams({
    spaceId: rule.spaceId,
    action: rule.action,
    ...(rule.vaultId ? { vaultId: rule.vaultId } : {}),
    ...(rule.agentPrincipalId
      ? { agentPrincipalId: rule.agentPrincipalId }
      : {}),
  });
  let code = "RESET";
  try {
    await akp(`/v1/team-policies?${query}`, { method: "DELETE" });
  } catch (error) {
    code = errorCode(error);
  }
  done(form, code);
}

/** The longest an agent may go without use in a whole space. */
export async function saveAgentLifetime(form: FormData): Promise<void> {
  let code = "SAVED";
  try {
    await akp(
      `/v1/spaces/${encodeURIComponent(String(form.get("spaceId") ?? ""))}/agent-lifetime`,
      {
        method: "PUT",
        body: JSON.stringify({ days: Number(form.get("days") ?? 365) }),
      },
    );
  } catch (error) {
    code = errorCode(error);
  }
  done(form, code);
}
