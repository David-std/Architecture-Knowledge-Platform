import type { IconName } from "../app/components/icons";
import { locale, localized, t } from "./i18n";
/** Roles that can be given in a base, from least to most access. */
export const VAULT_ROLES = [
  "VIEWER",
  "CONTRIBUTOR",
  "CURATOR",
  "REVIEWER",
  "ARCHITECT",
  "ADMIN",
] as const;

const PERMISSIONS: Readonly<Record<string, string>> = localized(() => ({
  "knowledge:read": t("consultar"),
  "source:read": t("abrir fuentes"),
  "source:write": t("añadir fuentes"),
  "knowledge:propose": t("proponer cambios"),
  "knowledge:curate": t("cuidar lo que ya hay"),
  "knowledge:review": t("decidir revisiones"),
  "eval:run": t("lanzar evaluaciones"),
  admin: t("administrar personas y ajustes"),
}));

/** What a set of permissions lets someone do, as one sentence. */
export function abilities(permissions: readonly string[]): string {
  if (!permissions.length) return t("No puede hacer nada en esta base.");
  const names = permissions.map((permission) =>
    Object.hasOwn(PERMISSIONS, permission)
      ? PERMISSIONS[permission]!
      : permission,
  );
  return t`Puede ${new Intl.ListFormat(locale(), { type: "conjunction" }).format(names)}.`;
}

/**
 * What the API grants with each role. Shown before changing one; the API
 * decides the permissions, so an actual person's are read from the API.
 */
export const ROLE_EFFECT: Readonly<
  Record<(typeof VAULT_ROLES)[number], string>
> = localized(() => ({
  VIEWER: t("Consulta el conocimiento y abre las fuentes."),
  CONTRIBUTOR: t("Además, añade fuentes y propone cambios."),
  CURATOR: t(
    "Además de colaborar, cuida lo que ya hay: resuelve hallazgos de calidad, confirma el tipo de cada fuente y retira las que ya no valen.",
  ),
  REVIEWER: t(
    "Decide revisiones y cuida lo que ya hay, pero no añade fuentes ni propone cambios.",
  ),
  ARCHITECT: t(
    "Añade, propone, cuida, decide revisiones y lanza evaluaciones.",
  ),
  ADMIN: t("Todo lo anterior y administra personas, credenciales y ajustes."),
}));

const SHORT: Readonly<Record<string, string>> = localized(() => ({
  "knowledge:read": t("consulta"),
  "source:write": t("añade fuentes"),
  "knowledge:propose": t("propone"),
  "knowledge:curate": t("cuida lo que hay"),
  "knowledge:review": t("decide revisiones"),
  admin: t("administra"),
}));

const SHORT_ACTIONS: Readonly<Record<string, string>> = localized(() => ({
  "knowledge:read": t("lee"),
  "workspace:read": t("lee"),
  "workspace:claim": t("reserva trabajo"),
  "workspace:handoff": t("traspasa"),
  "workspace:event:append": t("anota"),
  "knowledge:propose": t("propone"),
  "knowledge:review": t("decide revisiones"),
  "source:add": t("añade fuentes"),
  "model:serve": t("hace el trabajo de modelo"),
  "tickets:write": t("escribe en tickets"),
}));

/** The codes in the order of the table, so equal sets read equal. */
function brief(
  codes: readonly string[],
  words: Readonly<Record<string, string>>,
): string {
  const known = Object.keys(words).filter((code) => codes.includes(code));
  const names = [...new Set(known.map((code) => words[code]!))];
  if (!names.length) return codes.length ? t("Ver el detalle") : t("Nada");
  const text = new Intl.ListFormat(locale(), { type: "conjunction" }).format(
    names,
  );
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The main abilities on one line; the full list belongs in the detail. */
export const briefAbilities = (permissions: readonly string[]) =>
  brief(permissions, SHORT);

export const briefActions = (actions: readonly string[]) =>
  actions.includes("*") ? t("Todo") : brief(actions, SHORT_ACTIONS);

/** What each role may do, for them to be compared at a glance. */
export const ABILITIES: ReadonlyArray<{
  icon: IconName;
  label: string;
  roles: ReadonlyArray<(typeof VAULT_ROLES)[number]>;
}> = localized(() => [
  { icon: "ask", label: t("Consultar"), roles: VAULT_ROLES },
  {
    icon: "add",
    label: t("Añadir fuentes"),
    roles: ["CONTRIBUTOR", "CURATOR", "ARCHITECT", "ADMIN"],
  },
  {
    icon: "draft",
    label: t("Proponer cambios"),
    roles: ["CONTRIBUTOR", "CURATOR", "ARCHITECT", "ADMIN"],
  },
  {
    icon: "quality",
    label: t("Cuidar lo que ya hay"),
    roles: ["CURATOR", "REVIEWER", "ARCHITECT", "ADMIN"],
  },
  {
    icon: "review",
    label: t("Decidir revisiones"),
    roles: ["REVIEWER", "ARCHITECT", "ADMIN"],
  },
  {
    icon: "evaluation",
    label: t("Lanzar evaluaciones"),
    roles: ["ARCHITECT", "ADMIN"],
  },
  {
    icon: "settings",
    label: t("Administrar personas y ajustes"),
    roles: ["ADMIN"],
  },
]);
