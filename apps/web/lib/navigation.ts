/** Destinations grouped by the task they serve, not by subsystem. */
export const navigation = [
  {
    id: "work",
    label: "Trabajo",
    home: "/",
    groups: [
      {
        label: "Lo que te toca",
        links: [
          { href: "/", label: "Inicio" },
          { href: "/reviews", label: "Revisiones" },
          { href: "/decisions", label: "Decisiones" },
        ],
      },
      {
        label: "Agentes y ayuda",
        links: [
          { href: "/agents", label: "Mis agentes" },
          { href: "/getting-started", label: "Primeros pasos" },
        ],
      },
    ],
  },
  {
    id: "knowledge",
    label: "Conocimiento",
    home: "/ask",
    groups: [
      {
        label: "Consultar",
        links: [
          { href: "/ask", label: "Preguntar" },
          { href: "/search", label: "Buscar" },
          { href: "/graph", label: "Relaciones" },
        ],
      },
      {
        label: "Contenido",
        links: [
          { href: "/knowledge-bases", label: "Bases de conocimiento" },
          { href: "/sources", label: "Fuentes" },
          { href: "/author", label: "Proponer conocimiento" },
        ],
      },
      {
        label: "Incorporar",
        links: [
          { href: "/ingest", label: "Añadir fuentes" },
          { href: "/jobs", label: "Procesamiento" },
        ],
      },
    ],
  },
  {
    id: "admin",
    label: "Administrar",
    home: "/admin/team",
    groups: [
      {
        label: "Personas y permisos",
        links: [
          { href: "/admin/team", label: "Equipo" },
          { href: "/admin/team-policies", label: "Políticas del equipo" },
          { href: "/admin/spaces", label: "Espacios" },
        ],
      },
      {
        label: "Estado y calidad",
        links: [
          { href: "/admin/health", label: "Salud" },
          { href: "/admin/assurance", label: "Controles de calidad" },
          { href: "/evals", label: "Evaluaciones" },
          { href: "/admin/audit", label: "Auditoría" },
        ],
      },
      {
        label: "Modelos y conexiones",
        links: [
          { href: "/admin/models", label: "Modelos" },
          { href: "/admin/profiles", label: "Perfiles" },
          { href: "/admin/connectors", label: "Conectores" },
          { href: "/admin/ticket-write-back", label: "Escritura en tickets" },
        ],
      },
    ],
  },
] as const;

const links = navigation.flatMap((area) =>
  area.groups.flatMap((group) =>
    group.links.map((link) => ({ ...link, area: area.id })),
  ),
);

const within = (pathname: string, href: string) =>
  href === "/" ? pathname === "/" : `${pathname}/`.startsWith(`${href}/`);

export function areaForPath(pathname: string): string | null {
  const direct = links.find((link) => within(pathname, link.href));
  if (direct) return direct.area;
  if (/^\/(work|services|sessions)(\/|$)/.test(pathname)) return "work";
  if (/^\/(documents|knowledge)(\/|$)/.test(pathname)) return "knowledge";
  return null;
}

/** The list a detail page belongs to; null on the lists themselves. */
export function parentForPath(
  pathname: string,
): { href: string; label: string } | null {
  const parent = links.find(
    (link) =>
      link.href !== "/" &&
      pathname !== link.href &&
      within(pathname, link.href),
  );
  if (parent) return { href: parent.href, label: parent.label };
  if (/^\/(work|services|sessions)(\/|$)/.test(pathname))
    return { href: "/", label: "Inicio" };
  if (/^\/(documents|knowledge)(\/|$)/.test(pathname))
    return { href: "/search", label: "Buscar" };
  return null;
}
