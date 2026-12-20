"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { akp } from "../../../lib/api";
import { errorCode, modelRoleFromForm } from "../../../lib/settings";

const UUID = /^[0-9a-f-]{36}$/iu;
const ROLE = /^[A-Z_]{1,40}$/u;

/** A knowledge base's settings page; anything else returns to Models. */
const SETTINGS_PAGE = /^\/knowledge-bases\/[0-9a-f-]{36}$/iu;

function target(form: FormData) {
  const spaceId = String(form.get("spaceId") ?? "");
  const role = String(form.get("role") ?? "");
  if (!UUID.test(spaceId) || !ROLE.test(role))
    throw new Error("MODEL_ROLE_TARGET_INVALID");
  const returnTo = String(form.get("returnTo") ?? "");
  const done = (code: string): never => {
    const result = `role=${encodeURIComponent(role)}&result=${encodeURIComponent(code)}`;
    revalidatePath("/admin/models");
    if (SETTINGS_PAGE.test(returnTo)) {
      revalidatePath(returnTo);
      redirect(`${returnTo}?tab=settings&${result}`);
    }
    redirect(`/admin/models?space=${encodeURIComponent(spaceId)}&${result}`);
  };
  return { spaceId, role, done };
}

const roleUrl = (spaceId: string, role: string) =>
  `/v1/spaces/${encodeURIComponent(spaceId)}/model-roles/${encodeURIComponent(role)}`;

export async function saveModelRole(form: FormData): Promise<void> {
  const { spaceId, role, done } = target(form);
  let code = "SAVED";
  try {
    await akp(roleUrl(spaceId, role), {
      method: "PUT",
      body: JSON.stringify(modelRoleFromForm(form)),
    });
  } catch (error) {
    code = errorCode(error);
  }
  return done(code);
}

export async function verifyModelRole(form: FormData): Promise<void> {
  const { spaceId, role, done } = target(form);
  let code: string;
  try {
    code = (
      await akp<{ code: string }>(`${roleUrl(spaceId, role)}/verify`, {
        method: "POST",
        body: JSON.stringify(modelRoleFromForm(form)),
      })
    ).code;
  } catch (error) {
    code = errorCode(error);
  }
  return done(code);
}

export async function resetModelRole(form: FormData): Promise<void> {
  const { spaceId, role, done } = target(form);
  let code = "RESET";
  try {
    await akp(roleUrl(spaceId, role), { method: "DELETE" });
  } catch (error) {
    code = errorCode(error);
  }
  return done(code);
}
