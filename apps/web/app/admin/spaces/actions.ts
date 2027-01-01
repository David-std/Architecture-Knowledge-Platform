"use server";

import { revalidatePath } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import { akp, akpRaw } from "../../../lib/api";
import { organizationRefusal } from "../../../lib/organizations";
import { errorCode } from "../../../lib/settings";

const field = (form: FormData, name: string) =>
  String(form.get(name) ?? "").trim();
const id = (form: FormData, name: string) =>
  encodeURIComponent(field(form, name));

/** Runs one change and goes back to the page with what came of it. */
async function change(
  route: string,
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  done: string,
  body?: object,
  back = "/admin/spaces?",
): Promise<never> {
  let code = done;
  try {
    await akp(route, {
      method,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    code = errorCode(error);
  }
  revalidatePath("/", "layout");
  redirect(`${back}result=${encodeURIComponent(code)}`);
}

export async function createOrganization(form: FormData): Promise<void> {
  await change("/v1/organizations", "POST", "ORGANIZATION_CREATED", {
    name: field(form, "name"),
  });
}

export async function renameOrganization(form: FormData): Promise<void> {
  await change(
    `/v1/organizations/${id(form, "organizationId")}`,
    "PATCH",
    "ORGANIZATION_RENAMED",
    { name: field(form, "name") },
  );
}

export async function createSpace(form: FormData): Promise<void> {
  await change(
    `/v1/organizations/${id(form, "organizationId")}/spaces`,
    "POST",
    "SPACE_CREATED",
    { name: field(form, "name"), visibility: field(form, "visibility") },
  );
}

export async function renameSpace(form: FormData): Promise<void> {
  await change(`/v1/spaces/${id(form, "spaceId")}`, "PATCH", "SPACE_RENAMED", {
    name: field(form, "name"),
  });
}

export async function changeBase(form: FormData): Promise<void> {
  const vaultId = id(form, "vaultId");
  await change(
    `/v1/vaults/${vaultId}`,
    "PATCH",
    "BASE_CHANGED",
    { name: field(form, "name"), visibility: field(form, "visibility") },
    field(form, "from") === "base" ? `/knowledge-bases/${vaultId}?` : undefined,
  );
}

/** Returns why not, or nothing: it is chosen without leaving the drawer. */
export async function changeCover(
  vaultId: string,
  design: string | null,
): Promise<string | null> {
  try {
    await akp(`/v1/vaults/${encodeURIComponent(vaultId)}/cover`, {
      method: "PUT",
      body: JSON.stringify({ design }),
    });
    return null;
  } catch (error) {
    unstable_rethrow(error);
    return errorCode(error);
  }
}

export async function createBase(form: FormData): Promise<void> {
  await change(
    `/v1/spaces/${id(form, "spaceId")}/bases`,
    "POST",
    "BASE_CREATED",
    { name: field(form, "name"), visibility: field(form, "visibility") },
  );
}

export async function changeOrganizationMember(form: FormData): Promise<void> {
  const route = `/v1/organizations/${id(form, "organizationId")}/members/${id(form, "userId")}`;
  if (field(form, "action") === "remove")
    await change(route, "DELETE", "MEMBER_REMOVED");
  await change(route, "PUT", "ROLE_CHANGED", { role: field(form, "role") });
}

export interface PasswordLink {
  token?: string;
  expiresAt?: string;
  problem?: string;
}

/** The link goes back to the page that asked for it, and nowhere else. */
export async function makePasswordLink(
  _before: PasswordLink,
  form: FormData,
): Promise<PasswordLink> {
  const response = await akpRaw(
    `/v1/organizations/${id(form, "organizationId")}/members/${id(form, "userId")}/password-link`,
    { method: "POST", body: "{}" },
  );
  const body = (await response.json().catch(() => ({}))) as {
    token?: string;
    expiresAt?: string;
    code?: string;
  };
  return response.ok && body.token && body.expiresAt
    ? { token: body.token, expiresAt: body.expiresAt }
    : { problem: organizationRefusal(body.code ?? "UNAVAILABLE") };
}

/** Puts a base away, or brings it back. */
export async function archiveBase(form: FormData): Promise<void> {
  const archived = field(form, "archived") === "true";
  await change(
    `/v1/vaults/${id(form, "vaultId")}`,
    "PATCH",
    archived ? "BASE_ARCHIVED" : "BASE_RESTORED",
    { archived },
  );
}
