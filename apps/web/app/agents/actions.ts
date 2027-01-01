"use server";
import { t } from "../../lib/i18n";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { akp, akpOptional, akpRaw } from "../../lib/api";
import type { IssueAgentState } from "./agent-types";
import type { Connection } from "./connections";

/**
 * Issues an agent principal owned by the signed-in member. The token is
 * returned to the form once and never stored by the console.
 */
export async function issueAgent(
  _previous: IssueAgentState,
  formData: FormData,
): Promise<IssueAgentState> {
  const sessionId = String(formData.get("sessionId") ?? "").trim();
  const label = String(formData.get("label") ?? "").trim();
  const durationMinutes = Number(formData.get("durationMinutes") ?? 43200);
  const allowedActions = formData.getAll("allowedActions").map(String);
  if (!sessionId || !allowedActions.length) {
    return {
      phase: "FAILED",
      code: "AGENT_SESSION_AND_ACTIONS_REQUIRED",
      actions: [],
    };
  }
  const response = await akpRaw(
    `/v1/sessions/${encodeURIComponent(sessionId)}/agent-processes`,
    {
      method: "POST",
      body: JSON.stringify({
        label: label || t("Agente de trabajo"),
        durationMinutes,
        allowedActions,
      }),
    },
  );
  const body = (await response.json()) as {
    code?: string;
    actions?: string[];
    token?: string;
    principal?: { id: string; displayName: string };
  };
  if (!response.ok || !body.token || !body.principal) {
    return {
      phase: "FAILED",
      code: body.code ?? `HTTP_${response.status}`,
      actions: body.actions ?? [],
    };
  }
  revalidatePath("/agents");
  return {
    phase: "ISSUED",
    principalId: body.principal.id,
    label: body.principal.displayName,
    token: body.token,
  };
}

/** Revokes one of the signed-in member's own agents. */
export async function revokeOwnAgent(formData: FormData) {
  const principalId = String(formData.get("principalId") ?? "").trim();
  if (!principalId) throw new Error("AGENT_PRINCIPAL_REQUIRED");
  await akp(`/v1/agent-processes/${encodeURIComponent(principalId)}/revoke`, {
    method: "POST",
    headers: { "idempotency-key": `web-agent-revoke-${randomUUID()}` },
  });
  revalidatePath("/agents");
}

/** Disconnects one of the person's own applications, at once. */
export async function revokeConnection(formData: FormData) {
  const connectionId = String(formData.get("connectionId") ?? "").trim();
  if (!connectionId) throw new Error("CONNECTION_REQUIRED");
  await akp(`/v1/connections/${encodeURIComponent(connectionId)}`, {
    method: "DELETE",
  });
  revalidatePath("/agents");
}

/** The connection that was not there when the page was opened, if any. */
export async function newConnection(
  known: readonly string[],
): Promise<{ clientName: string } | null> {
  const answer = await akpOptional<{ connections: Connection[] }>(
    "/v1/connections",
  );
  const found = answer?.connections.find(
    ({ id, revokedAt }) => !revokedAt && !known.includes(id),
  );
  return found ? { clientName: found.clientName } : null;
}

/** What a connected application may do from now on. */
export async function changeConnection(formData: FormData): Promise<void> {
  const actions = formData.getAll("actions").map(String);
  // One that may do nothing is one that is disconnected, and that is said.
  if (!actions.length) redirect("/agents?result=NOTHING_CHOSEN");
  await akp(
    `/v1/connections/${encodeURIComponent(String(formData.get("connectionId")))}`,
    { method: "PATCH", body: JSON.stringify({ actions }) },
  );
  revalidatePath("/agents");
  redirect("/agents?result=SAVED");
}
