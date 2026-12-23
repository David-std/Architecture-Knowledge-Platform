import type { IconName } from "../app/components/icons";

type NavLink = {
  href: string;
  label: string;
  icon: IconName;
  /** Pages of the same matter, opened from it; its own page is the first. */
  parts?: ReadonlyArray<{ href: string; label: string }>;
};
type NavArea = {
  id: "daily" | "admin";
  label: string;
  groups: Array<{ label: string | null; links: NavLink[] }>;
};

/**
 * What people use every day is always in view; administration opens in its
 * place, so neither list has to be long.
 */
export const navigation: readonly NavArea[] = [
  {
    id: "daily",
    label: "Consola",
    groups: [
      {
        label: null,
        links: [
          { href: "/", label: "Inicio", icon: "home" },
          { href: "/reviews", label: "Revisiones", icon: "review" },
          { href: "/decisions", label: "Decisiones", icon: "decision" },
          { href: "/agents", label: "Mis agentes", icon: "agent" },
        ],
      },
      {
        label: "Conocimiento",
        links: [
          {
            href: "/knowledge-bases",
            label: "Bases de conocimiento",
            icon: "base",
          },
          {
            href: "/sources",
            label: "Fuentes",
            icon: "source",
            parts: [
              { href: "/ingest", label: "Añadir" },
              { href: "/jobs", label: "Procesamiento" },
            ],
          },
          { href: "/graph", label: "Relaciones", icon: "relations" },
          { href: "/author", label: "Proponer", icon: "draft" },
        ],
      },
    ],
  },
  {
    id: "admin",
    label: "Administrar",
    groups: [
      {
        label: "Personas y permisos",
        links: [
          { href: "/admin/team", label: "Equipo", icon: "people" },
          {
            href: "/admin/team-policies",
            label: "Políticas del equipo",
            icon: "policy",
          },
          { href: "/admin/spaces", label: "Espacios", icon: "space" },
        ],
      },
      {
        label: "Estado y calidad",
        links: [
          { href: "/admin/health", label: "Salud", icon: "health" },
          {
            href: "/admin/assurance",
            label: "Controles de calidad",
            icon: "quality",
          },
          { href: "/evals", label: "Evaluaciones", icon: "evaluation" },
          { href: "/admin/audit", label: "Auditoría", icon: "audit" },
        ],
      },
      {
        label: "Modelos y conexiones",
        links: [
          { href: "/admin/models", label: "Modelos", icon: "model" },
          { href: "/admin/profiles", label: "Perfiles", icon: "profile" },
          { href: "/admin/connectors", label: "Conectores", icon: "connector" },
          {
            href: "/admin/ticket-write-back",
            label: "Escritura en tickets",
            icon: "ticket",
          },
        ],
      },
    ],
  },
];

/** Reached from their own controls in the sidebar instead of the lists. */
export const shortcuts: readonly NavLink[] = [
  { href: "/ask", label: "Preguntar", icon: "ask" },
  { href: "/search", label: "Buscar", icon: "search" },
  { href: "/getting-started", label: "Primeros pasos", icon: "help" },
];

const links = [
  ...navigation.flatMap((area) =>
    area.groups.flatMap((group) =>
      group.links.flatMap((link) =>
        [link, ...(link.parts ?? [])].map(({ href, label }) => ({
          href,
          label,
          area: area.id,
        })),
      ),
    ),
  ),
  ...shortcuts.map(({ href, label }) => ({
    href,
    label,
    area: "daily" as const,
  })),
];

const within = (pathname: string, href: string) =>
  href === "/" ? pathname === "/" : `${pathname}/`.startsWith(`${href}/`);

/** Which of the two lists the sidebar shows; null outside the console. */
export function areaForPath(pathname: string): NavArea["id"] | null {
  const direct = links.find((link) => within(pathname, link.href));
  if (direct) return direct.area;
  return /^\/(work|services|sessions|documents|knowledge)(\/|$)/.test(pathname)
    ? "daily"
    : null;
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
