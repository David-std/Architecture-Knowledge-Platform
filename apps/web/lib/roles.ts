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
  "knowledge:curate": "cuidar lo que ya hay",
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
  CURATOR:
    "Además de colaborar, cuida lo que ya hay: resuelve hallazgos de calidad, confirma el tipo de cada fuente y retira las que ya no valen.",
  REVIEWER:
    "Decide revisiones y cuida lo que ya hay, pero no añade fuentes ni propone cambios.",
  ARCHITECT: "Añade, propone, cuida, decide revisiones y lanza evaluaciones.",
  ADMIN: "Todo lo anterior y administra personas, credenciales y ajustes.",
};

const SHORT: Readonly<Record<string, string>> = {
  "knowledge:read": "consulta",
  "source:write": "añade fuentes",
  "knowledge:propose": "propone",
  "knowledge:curate": "cuida lo que hay",
  "knowledge:review": "decide revisiones",
  admin: "administra",
};

const SHORT_ACTIONS: Readonly<Record<string, string>> = {
  "knowledge:read": "lee",
  "workspace:read": "lee",
  "workspace:claim": "reserva trabajo",
  "workspace:handoff": "traspasa",
  "workspace:event:append": "anota",
  "knowledge:propose": "propone",
  "knowledge:review": "decide revisiones",
  "tickets:write": "escribe en tickets",
};

/** The codes in the order of the table, so equal sets read equal. */
function brief(
  codes: readonly string[],
  words: Readonly<Record<string, string>>,
): string {
  const known = Object.keys(words).filter((code) => codes.includes(code));
  const names = [...new Set(known.map((code) => words[code]!))];
  if (!names.length) return codes.length ? "Ver el detalle" : "Nada";
  const text = new Intl.ListFormat("es", { type: "conjunction" }).format(names);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The main abilities on one line; the full list belongs in the detail. */
export const briefAbilities = (permissions: readonly string[]) =>
  brief(permissions, SHORT);

export const briefActions = (actions: readonly string[]) =>
  actions.includes("*") ? "Todo" : brief(actions, SHORT_ACTIONS);
