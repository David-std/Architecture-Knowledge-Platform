import type { MarkName } from "./assistant-marks";
import { t } from "./i18n";

export type Platform = "windows" | "unix";

export interface SetupStep {
  text: string;
  /** What to copy, whole: a command to run, or an address to paste. */
  copy?: { value: string | Record<Platform, string>; command: boolean };
}

const command = (value: string | Record<Platform, string>) => ({
  value,
  command: true,
});
const place = (value: string) => ({ value, command: false });

/** One way to work with AKP from outside the console. */
export interface Assistant {
  id: string;
  name: string;
  mark: MarkName;
  where: string;
  /** It runs in the cloud, so it only reaches an address of the internet. */
  fromInternet: boolean;
  steps: SetupStep[];
  otherwise?: { title: string; steps: SetupStep[] };
}

const NAME = "akp";

/** Whether only this computer, or its network, reaches an address. */
export function reachOf(address: string): "COMPUTER" | "NETWORK" | "INTERNET" {
  const { hostname, protocol } = new URL(address);
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "[::1]" ||
    hostname.startsWith("127.")
  )
    return "COMPUTER";
  if (
    protocol !== "https:" ||
    !hostname.includes(".") ||
    /^(?:10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/u.test(
      hostname,
    ) ||
    /\.(?:local|lan|internal|home\.arpa)$/u.test(hostname)
  )
    return "NETWORK";
  return "INTERNET";
}

/**
 * What to do in each assistant, written with the address this console is
 * reached at. Product names are only in this file.
 */
export function assistants(address: string): Assistant[] {
  const url = `${address}/mcp`;
  const cli = `${address}/cli/akp.tgz`;
  const approve = {
    text: t("Aprueba la conexión en la página de AKP que se abre."),
  };
  return [
    {
      id: "claude-code",
      name: "Claude Code",
      mark: "pixels",
      where: t("En la terminal o en el editor"),
      fromInternet: false,
      steps: [
        {
          text: t("Pega esto en una terminal:"),
          copy: command(
            `claude mcp add --transport http --scope user ${NAME} ${url}`,
          ),
        },
        {
          text: t`Abre ${"Claude Code"}, escribe /mcp, elige ${NAME} e inicia sesión.`,
        },
        approve,
      ],
    },
    {
      // Its desktop application and its terminal command share the settings.
      id: "chatgpt",
      name: "ChatGPT",
      mark: "knot",
      where: t("En la aplicación de escritorio o en la terminal"),
      fromInternet: false,
      steps: [
        {
          text: t`En los ajustes, abre los servidores MCP y añade uno por dirección con el nombre ${NAME}:`,
          copy: place(url),
        },
        { text: t("Guarda y pulsa el botón para autenticarte.") },
        approve,
      ],
      otherwise: {
        title: t("Si usas su orden de terminal"),
        steps: [
          {
            text: t("Añádelo:"),
            copy: command(`codex mcp add ${NAME} --url ${url}`),
          },
          {
            text: t("Inicia sesión:"),
            copy: command(`codex mcp login ${NAME}`),
          },
        ],
      },
    },
    {
      id: "claude",
      name: "Claude",
      mark: "spark",
      where: t("En la web, el escritorio y el móvil"),
      fromInternet: true,
      steps: [
        {
          text: t(
            "En los ajustes, abre los conectores y añade uno personalizado con esta dirección:",
          ),
          copy: place(url),
        },
        { text: t("Pulsa para conectarlo.") },
        approve,
      ],
    },
    {
      id: "other",
      name: t("Otro asistente"),
      mark: "link",
      where: t("Cualquiera que hable MCP"),
      fromInternet: false,
      steps: [
        {
          text: t("Añade un servidor MCP remoto con esta dirección:"),
          copy: place(url),
        },
        approve,
      ],
      otherwise: {
        title: t("Si solo sabe arrancar programas"),
        steps: [
          {
            text: t("Dale esta orden. Necesita Node 20 o posterior:"),
            copy: command(`npx -y ${cli} mcp --server ${address}`),
          },
        ],
      },
    },
    {
      id: "terminal",
      name: "Terminal",
      mark: "prompt",
      where: t("Para ti, tus guiones y tus agentes"),
      fromInternet: false,
      steps: [
        {
          text: t(
            "Pega esto en una terminal. Instala la orden akp e inicia sesión:",
          ),
          copy: command({
            windows: `irm ${address}/install.ps1 | iex`,
            unix: `curl -fsSL ${address}/install.sh | sh`,
          }),
        },
        approve,
        { text: t("Prueba que funciona:"), copy: command("akp base list") },
      ],
      otherwise: {
        title: t("Con tu propio Node, versión 20 o posterior"),
        steps: [
          {
            text: t("Instala la orden akp:"),
            copy: command(`npm install -g ${cli}`),
          },
          {
            text: t("Inicia sesión:"),
            copy: command(`akp auth login --server ${address}`),
          },
        ],
      },
    },
  ];
}
