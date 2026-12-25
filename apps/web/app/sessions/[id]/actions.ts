"use server";
import { t } from "../../../lib/i18n";

import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { akp } from "../../../lib/api";

function required(formData: FormData, name: string): string {
  const value = String(formData.get(name) ?? "").trim();
  if (!value) throw new Error(`PROVIDER_REF_${name.toUpperCase()}_REQUIRED`);
  return value;
}

function href(
  sessionId: string,
  key?: "notice" | "error",
  value?: string,
): string {
  const base = `/sessions/${encodeURIComponent(sessionId)}`;
  if (!key || !value) return base;
  return `${base}?${key}=${encodeURIComponent(value)}`;
}

export async function linkProviderReference(formData: FormData) {
  const sessionId = required(formData, "sessionId");
  try {
    await akp(`/v1/sessions/${encodeURIComponent(sessionId)}/provider-refs`, {
      method: "POST",
      headers: {
        "idempotency-key": `web-provider-link-${randomUUID()}`,
      },
      body: JSON.stringify({
        connectorId: required(formData, "connectorId"),
        objectId: required(formData, "objectId"),
        workObjectClass:
          String(formData.get("workObjectClass") ?? "").trim() || "WORK_ITEM",
      }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    redirect(href(sessionId, "error", message));
  }
  redirect(href(sessionId, "notice", t("Elemento vinculado a la sesión")));
}

export async function addPerson(formData: FormData) {
  const sessionId = required(formData, "sessionId");
  try {
    await akp(`/v1/sessions/${encodeURIComponent(sessionId)}/participants`, {
      method: "POST",
      headers: { "idempotency-key": `web-participant-${randomUUID()}` },
      body: JSON.stringify({ userId: required(formData, "userId") }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    redirect(href(sessionId, "error", message));
  }
  redirect(href(sessionId, "notice", t("Persona añadida a la sesión")));
}

/** Pins the session to the knowledge there is now, so that work can go on. */
export async function refreshSession(formData: FormData) {
  const sessionId = required(formData, "sessionId");
  const asked = String(formData.get("back") ?? "");
  const back = /^\/(?:decisions|sessions)[/?]/u.test(asked)
    ? asked
    : href(sessionId);
  const to = (key: "notice" | "error", value: string) =>
    `${back}${back.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(value)}`;
  try {
    await akp(`/v1/sessions/${encodeURIComponent(sessionId)}/refresh`, {
      method: "POST",
      headers: { "idempotency-key": `web-session-refresh-${randomUUID()}` },
    });
  } catch (error) {
    redirect(to("error", error instanceof Error ? error.message : ""));
  }
  redirect(to("notice", t("La sesión sigue con el conocimiento de ahora")));
}
