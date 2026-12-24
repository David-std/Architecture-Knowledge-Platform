import { localized, t } from "./i18n";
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
export const navigation: readonly NavArea[] = localized(() => [
  {
    id: "daily",
    label: t("Consola"),
    groups: [
      {
        label: null,
        links: [
          { href: "/", label: t("Inicio"), icon: "home" },
          { href: "/reviews", label: t("Revisiones"), icon: "review" },
          { href: "/decisions", label: t("Decisiones"), icon: "decision" },
          { href: "/agents", label: t("Mis agentes"), icon: "agent" },
        ],
      },
      {
        label: t("Conocimiento"),
        links: [
          {
            href: "/knowledge-bases",
            label: t("Bases de conocimiento"),
            icon: "base",
          },
          {
            href: "/sources",
            label: t("Fuentes"),
            icon: "source",
            parts: [
              { href: "/ingest", label: t("Añadir") },
              { href: "/jobs", label: t("Procesamiento") },
            ],
          },
          { href: "/graph", label: t("Relaciones"), icon: "relations" },
          { href: "/code", label: t("Código"), icon: "code" },
          { href: "/author", label: t("Proponer"), icon: "draft" },
        ],
      },
    ],
  },
  {
    id: "admin",
    label: t("Administrar"),
    groups: [
      {
        label: t("Personas y permisos"),
        links: [
          { href: "/admin/team", label: t("Equipo"), icon: "people" },
          {
            href: "/admin/team-policies",
            label: t("Políticas del equipo"),
            icon: "policy",
          },
          { href: "/admin/spaces", label: t("Organización"), icon: "space" },
        ],
      },
      {
        label: t("Estado y calidad"),
        links: [
          { href: "/admin/health", label: t("Salud"), icon: "health" },
          {
            href: "/admin/assurance",
            label: t("Controles de calidad"),
            icon: "quality",
          },
          { href: "/evals", label: t("Evaluaciones"), icon: "evaluation" },
          { href: "/admin/audit", label: t("Auditoría"), icon: "audit" },
        ],
      },
      {
        label: t("Modelos y conexiones"),
        links: [
          { href: "/admin/models", label: t("Modelos"), icon: "model" },
          { href: "/admin/profiles", label: t("Perfiles"), icon: "profile" },
          {
            href: "/admin/connectors",
            label: t("Conexiones"),
            icon: "connector",
          },
          {
            href: "/admin/ticket-write-back",
            label: t("Escritura en tickets"),
            icon: "ticket",
          },
        ],
      },
    ],
  },
]);

/** Reached from their own controls in the sidebar instead of the lists. */
export const shortcuts: readonly NavLink[] = localized(() => [
  { href: "/ask", label: t("Preguntar"), icon: "ask" },
  { href: "/search", label: t("Buscar"), icon: "search" },
  { href: "/getting-started", label: t("Primeros pasos"), icon: "help" },
]);

const links = localized(() => [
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
]);

const within = (pathname: string, href: string) =>
  href === "/" ? pathname === "/" : `${pathname}/`.startsWith(`${href}/`);

/** Which of the two lists the sidebar shows; null outside the console. */
export function areaForPath(pathname: string): NavArea["id"] | null {
  const direct = links.find((link) => within(pathname, link.href));
  if (direct) return direct.area;
  return /^\/(work|services|sessions|documents|knowledge|conectar)(\/|$)/.test(
    pathname,
  )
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
    return { href: "/", label: t("Inicio") };
  if (/^\/(documents|knowledge)(\/|$)/.test(pathname))
    return { href: "/search", label: t("Buscar") };
  return null;
}
