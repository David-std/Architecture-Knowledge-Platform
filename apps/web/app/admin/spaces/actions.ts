"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { akp } from "../../../lib/api";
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
  redirect(`/admin/spaces?result=${encodeURIComponent(code)}`);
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
