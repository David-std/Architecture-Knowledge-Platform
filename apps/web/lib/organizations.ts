import { localized, t } from "./i18n";

export interface OrganizationSpace {
  id: string;
  slug: string;
  name: string;
  visibility: string;
  roles: string[];
  bases: number;
  /** The bases that were put away, for who may bring them back. */
  archived?: Array<{ id: string; name: string }>;
}

export interface Organization {
  id: string;
  slug: string;
  name: string;
  role: "OWNER" | "ADMIN" | "MEMBER";
  members: number;
  spaces: OrganizationSpace[];
}

export const ORGANIZATION_ROLE: Readonly<Record<string, string>> = localized(
  () => ({
    OWNER: t("Propietario"),
    ADMIN: t("Administración"),
    MEMBER: t("Miembro"),
  }),
);

const RESULTS: Readonly<Record<string, string>> = localized(() => ({
  ORGANIZATION_CREATED: t("Organización creada. Ya puedes añadir espacios."),
  ORGANIZATION_RENAMED: t("Nombre cambiado."),
  SPACE_RENAMED: t("Nombre cambiado."),
  BASE_CHANGED: t("Base cambiada."),
  BASE_ARCHIVED: t("Base archivada. Puedes recuperarla cuando quieras."),
  BASE_RESTORED: t("Base recuperada."),
  ACCOUNT_RENAMED: t("Nombre cambiado."),
  PASSWORD_CHANGED: t(
    "Contraseña cambiada. Se cerraron las demás sesiones que tenías abiertas.",
  ),
  OTHER_SESSIONS_CLOSED: t("Las demás sesiones están cerradas."),
  SPACE_CREATED: t("Espacio creado. El siguiente paso es darle una base."),
  BASE_CREATED: t("Base creada. Ya puedes añadirle fuentes."),
  ROLE_CHANGED: t("Rol cambiado."),
  MEMBER_REMOVED: t(
    "Se le quitó el acceso a la organización y a todo lo que contiene.",
  ),
  INVITATION_REVOKED: t("Invitación anulada: el enlace ya no sirve."),
}));

const REFUSALS: Readonly<Record<string, string>> = localized(() => ({
  ORGANIZATION_CREATION_DENIED: t(
    "Solo quien ya es propietario de una organización puede crear otra.",
  ),
  ORGANIZATION_ROLE_REQUIRED: t("Tu rol en la organización no lo permite."),
  ORGANIZATION_LAST_OWNER: t(
    "Es el único propietario. Nombra antes a otra persona.",
  ),
  ALREADY_SPACE_MEMBER: t("Esa persona ya está en el espacio."),
  INVITATION_EMAIL_INVALID: t(
    "Escribe un correo completo, como nombre@equipo.com.",
  ),
  ACCOUNT_EXISTS: t(
    "Ya hay una cuenta con ese correo. Entra con ella, o usa el enlace si te invitaron.",
  ),
  SIGN_UP_CLOSED: t(
    "En este servidor se entra con invitación. Pídela a quien lleva el equipo.",
  ),
  TOO_MANY_ACCOUNTS: t("Demasiados intentos. Vuelve a probar en una hora."),
  INVITATION_BASE_NOT_FOUND: t("Una de las bases elegidas ya no existe."),
  INVITATION_NOT_OPEN: t("Esa invitación ya se usó o se anuló."),
  INVITATION_NOT_VALID: t(
    "El enlace no sirve: ya se usó, se anuló o caducó. Pide otro a quien te invitó.",
  ),
  PASSWORD_LINK_NOT_VALID: t(
    "El enlace no sirve: ya se usó, se cambió por otro o caducó. Pide otro a quien dirige tu organización.",
  ),
  PASSWORD_LINK_NOT_ALLOWED: t(
    "No se puede con esta cuenta: también es de otra organización, dirige esta o entra con el acceso de una empresa.",
  ),
  INVITATION_SIGN_IN_REQUIRED: t(
    "Ya hay una cuenta con ese correo. Entra con ella para aceptar.",
  ),
  INVITATION_FOR_ANOTHER_ACCOUNT: t(
    "La invitación es para otro correo. Entra con la cuenta invitada.",
  ),
  VAULT_KEY_CONFLICT: t("Ya hay una base con esa clave."),
  VAULT_NAME_TAKEN: t("Ya hay una base con ese nombre en este espacio."),
  COVER_NOT_ACCEPTED: t("Ese archivo no es una imagen PNG, JPEG o WebP."),
  COVER_TOO_LARGE: t("La imagen pesa más de 15 MB. Prueba con otra."),
  VAULT_NOT_FOUND: t("Esa base no existe o no la administras."),
  CURRENT_PASSWORD_WRONG: t("La contraseña de ahora no es esa."),
  PASSWORDS_DIFFER: t("Las dos contraseñas nuevas no son iguales."),
  PASSWORD_NOT_ACCEPTED: t(
    "Esa contraseña no sirve: necesita al menos 12 caracteres, no ser muy conocida y no contener tu correo.",
  ),
  PASSWORD_CHANGED_MEANWHILE: t(
    "La contraseña cambió mientras tanto. Vuelve a entrar.",
  ),
  SIGN_IN_THROTTLED: t(
    "Demasiados intentos fallidos. Espera unos minutos y vuelve a probar.",
  ),
  SPACE_NOT_FOUND: t("Ese espacio no existe o no lo administras."),
  PASSWORD_TOO_SHORT: t("La contraseña necesita al menos 12 caracteres."),
  PASSWORD_TOO_LONG: t("La contraseña es demasiado larga."),
  PASSWORD_TOO_COMMON: t("Esa contraseña es muy conocida. Elige otra."),
  PASSWORD_CONTAINS_ACCOUNT_NAME: t(
    "La contraseña no puede contener tu correo.",
  ),
}));

/** What an action did, or why it did not, from the code in the address. */
export function organizationResult(
  code: string | undefined,
): { tone: "ok" | "critical"; text: string } | null {
  if (!code) return null;
  if (Object.hasOwn(RESULTS, code)) return { tone: "ok", text: RESULTS[code]! };
  return { tone: "critical", text: organizationRefusal(code) };
}

export const organizationRefusal = (code: string): string =>
  Object.hasOwn(REFUSALS, code)
    ? REFUSALS[code]!
    : t`No se pudo completar (${code}).`;
