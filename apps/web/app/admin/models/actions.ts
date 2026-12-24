"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { akp } from "../../../lib/api";
import {
  ASSISTANT_ROLES,
  errorCode,
  modelRoleFromForm,
  type ModelRolesResponse,
} from "../../../lib/settings";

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

/**
 * One choice for every task that can take it. The assistant does not need a
 * translator: whoever asks through it already asks in both languages.
 */
export async function saveEveryRole(form: FormData): Promise<void> {
  const spaceId = String(form.get("spaceId") ?? "");
  if (!UUID.test(spaceId)) throw new Error("MODEL_ROLE_TARGET_INVALID");
  let { apiKey, ...setting } = modelRoleFromForm(form);
  let code = "SAVED";
  for (const role of form.getAll("role").map(String)) {
    if (!ROLE.test(role)) continue;
    const without =
      setting.providerKind === "ASSISTANT" && !ASSISTANT_ROLES.has(role);
    try {
      const { roles } = await akp<ModelRolesResponse>(roleUrl(spaceId, role), {
        method: without ? "DELETE" : "PUT",
        ...(without
          ? {}
          : {
              body: JSON.stringify({
                ...setting,
                ...(apiKey ? { apiKey } : {}),
              }),
            }),
      });
      // The key is kept once: the other tasks name the one just saved.
      const saved = roles.find((each) => each.role === role)?.setting;
      if (
        apiKey &&
        saved?.providerKind === "ANTHROPIC" &&
        saved.credentialEnv
      ) {
        setting = {
          providerKind: "ANTHROPIC",
          model: saved.model,
          credentialEnv: saved.credentialEnv,
        };
        apiKey = undefined;
      }
    } catch (error) {
      code = errorCode(error);
      break;
    }
  }
  revalidatePath("/admin/models");
  redirect(
    `/admin/models?space=${encodeURIComponent(spaceId)}&result=${encodeURIComponent(code)}`,
  );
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
