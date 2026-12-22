/** Roles that can be given in a base, from least to most access. */
export const VAULT_ROLES = [
  "VIEWER",
  "CONTRIBUTOR",
  "CURATOR",
  "REVIEWER",
  "ARCHITECT",
  "ADMIN",
] as const;

const PERMISSIONS: Readonly<Record<string, string>> = {
  "knowledge:read": "consultar",
  "source:read": "abrir fuentes",
  "source:write": "añadir fuentes",
  "knowledge:propose": "proponer cambios",
  "knowledge:review": "decidir revisiones",
  "eval:run": "lanzar evaluaciones",
  admin: "administrar personas y ajustes",
};

/** What a set of permissions lets someone do, as one sentence. */
export function abilities(permissions: readonly string[]): string {
  if (!permissions.length) return "No puede hacer nada en esta base.";
  const names = permissions.map((permission) =>
    Object.hasOwn(PERMISSIONS, permission)
      ? PERMISSIONS[permission]!
      : permission,
  );
  return `Puede ${new Intl.ListFormat("es", { type: "conjunction" }).format(names)}.`;
}

/**
 * What the API grants with each role. Shown before changing one; the API
 * decides the permissions, so an actual person's are read from the API.
 */
export const ROLE_EFFECT: Readonly<
  Record<(typeof VAULT_ROLES)[number], string>
> = {
  VIEWER: "Consulta el conocimiento y abre las fuentes.",
  CONTRIBUTOR: "Además, añade fuentes y propone cambios.",
  CURATOR: "Hoy permite lo mismo que Colaboración.",
  REVIEWER:
    "Consulta y decide revisiones, pero no añade fuentes ni propone cambios.",
  ARCHITECT: "Añade, propone, decide revisiones y lanza evaluaciones.",
  ADMIN: "Todo lo anterior y administra personas, credenciales y ajustes.",
};
