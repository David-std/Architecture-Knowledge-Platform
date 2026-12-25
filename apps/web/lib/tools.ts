import { localized, t } from "./i18n";
import type { Tone } from "../app/components/ui";

export type ToolId = "github" | "linear" | "jira";

export interface ToolConnection {
  id: string;
  provider: ToolId;
  active: boolean;
  connected: boolean;
  account: string | null;
  site: string | null;
  places: string[];
  health: string | null;
  lastSuccessAt: string | null;
  lastErrorCode: string | null;
  objects: number;
  writing: {
    enabled: boolean;
    mode: "DRY_RUN" | "LIVE";
    account: string | null;
    /** Where it may create tickets. */
    targets: Array<{ id: string; name: string }>;
  } | null;
}

export interface Tool {
  id: ToolId;
  name: string;
  /** On a grid of 24, from Simple Icons (CC0). */
  mark: string;
  /** What comes from it. */
  brings: string;
  /** What is chosen to read: repositories, projects or teams. */
  places: string;
  allPlaces: string | null;
  /** Where its token is made, and what to do there. */
  reading: { href: string; steps: string[] };
  writing: { href: string; steps: string[] };
  /** Its own MCP server, and where it says how to add it to each assistant. */
  mcp: { address: string; guide: string };
}

const github = (name: string, permissions: string) =>
  `https://github.com/settings/personal-access-tokens/new?name=${name}&${permissions}`;

export const TOOLS: readonly Tool[] = localized(() => [
  {
    id: "github",
    mcp: {
      address: "https://api.githubcopilot.com/mcp/",
      guide: "https://github.com/github/github-mcp-server",
    },
    name: "GitHub",
    mark: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
    brings: t("Issues y pull requests"),
    places: t("Repositorios"),
    allPlaces: null,
    reading: {
      href: github("AKP", "issues=read&pull_requests=read"),
      steps: [
        t(
          "En «Resource owner» elige tu cuenta o tu organización, y en «Repository access», los repositorios.",
        ),
        t("En «Permissions», deja «Issues» y «Pull requests» en solo lectura."),
        t("Pulsa «Generate token» y pégalo aquí."),
      ],
    },
    writing: {
      href: github("AKP-escritura", "issues=write&pull_requests=write"),
      steps: [
        t(
          "En «Resource owner» elige tu cuenta o tu organización, y en «Repository access», los repositorios.",
        ),
        t(
          "En «Permissions», pon «Issues» y «Pull requests» en lectura y escritura.",
        ),
        t("Pulsa «Generate token» y pégalo aquí."),
      ],
    },
  },
  {
    id: "linear",
    mcp: {
      address: "https://mcp.linear.app/mcp",
      guide: "https://linear.app/docs/mcp",
    },
    name: "Linear",
    mark: "M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z",
    brings: t("Issues de tus equipos"),
    places: t("Equipos"),
    allPlaces: t("Todos los equipos"),
    reading: {
      href: "https://linear.app/settings/account/security",
      steps: [
        t(
          "En «Security & access», baja hasta «Personal API keys» y pulsa «New API key».",
        ),
        t("Elige «Only select permissions» y marca solo «Read»."),
        t("Copia la clave y pégala aquí."),
      ],
    },
    writing: {
      href: "https://linear.app/settings/account/security",
      steps: [
        t(
          "En «Security & access», baja hasta «Personal API keys» y pulsa «New API key».",
        ),
        t("Elige «Only select permissions» y marca «Read» y «Write»."),
        t("Copia la clave y pégala aquí."),
      ],
    },
  },
  {
    id: "jira",
    mcp: {
      address: "https://mcp.atlassian.com/v2/mcp",
      guide:
        "https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/",
    },
    name: "Jira",
    mark: "M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005zm5.723-5.756H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001zM23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z",
    brings: t("Tickets de tus proyectos"),
    places: t("Proyectos"),
    allPlaces: t("Todos los proyectos"),
    reading: {
      href: "https://id.atlassian.com/manage-profile/security/api-tokens",
      steps: [
        t("Pulsa «Create API token», ponle un nombre y una fecha de fin."),
        t("Copia el token y pégalo aquí."),
        t("Escribe el correo de esa cuenta y la dirección de tu Jira."),
      ],
    },
    writing: {
      href: "https://id.atlassian.com/manage-profile/security/api-tokens",
      steps: [
        t("Pulsa «Create API token», ponle un nombre y una fecha de fin."),
        t("Copia el token y pégalo aquí."),
        t(
          "Escribe el correo de esa cuenta, que ha de poder editar los proyectos.",
        ),
      ],
    },
  },
]);

export const toolOf = (id: string | undefined): Tool | undefined =>
  TOOLS.find((tool) => tool.id === id);

/** Why a tool said no, and what to do about it. */
const REFUSALS: Readonly<Record<string, string>> = localized(() => ({
  TOOL_TOKEN_REFUSED: t(
    "La herramienta no reconoce ese token. Cópialo otra vez entero o crea uno nuevo.",
  ),
  TOOL_PERMISSION_MISSING: t(
    "Al token le falta un permiso. Revisa los del paso anterior.",
  ),
  TOOL_SITE_INVALID: t(
    "Esa dirección de Jira no existe. Es la que ves al abrir Jira, como equipo.atlassian.net.",
  ),
  TOOL_UNREACHABLE: t("La herramienta no responde. Inténtalo en un momento."),
  TOOL_PLACES_INVALID: t("Elige al menos uno."),
  TOOL_TOKEN_REQUIRED: t("Pega un token para volver a conectar."),
  CREDENTIAL_STORE_UNAVAILABLE: t(
    "A este servidor le falta la clave con la que se cifran los tokens (AKP_CREDENTIALS_KEY).",
  ),
  VAULT_ACCESS_DENIED: t("Solo quien administra toda la base puede hacerlo."),
  INVALID_REQUEST: t("Falta algún dato o no tiene la forma esperada."),
}));

export const refusal = (code: string): string =>
  Object.hasOwn(REFUSALS, code)
    ? REFUSALS[code]!
    : t`No se pudo completar (${code}).`;

/** How a connection is doing, in two words, and what to do when it is not. */
export function toolState(connection: ToolConnection): {
  label: string;
  tone: Tone;
  problem: string | null;
} {
  if (!connection.connected)
    return { label: t("Desconectada"), tone: "quiet", problem: null };
  if (!connection.active)
    return { label: t("En pausa"), tone: "quiet", problem: null };
  const code = connection.lastErrorCode;
  if (code)
    return /_40[13]$|CREDENTIAL/u.test(code)
      ? {
          label: t("Token rechazado"),
          tone: "critical",
          problem: t("El token caducó o perdió permisos: pon otro."),
        }
      : {
          label: t("Con problemas"),
          tone: "attention",
          problem: t(
            "La última lectura no terminó. Se repite sola cada pocos minutos.",
          ),
        };
  return connection.lastSuccessAt
    ? { label: t("Al día"), tone: "ok", problem: null }
    : { label: t("Leyendo por primera vez"), tone: "quiet", problem: null };
}
