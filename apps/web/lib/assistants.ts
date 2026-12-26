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

export interface Way {
  id: string;
  title: string;
  /** It connects from the cloud, so it only reaches a public address. */
  fromInternet: boolean;
  steps: SetupStep[];
}

export interface Assistant {
  id: string;
  name: string;
  mark: MarkName;
  where: string;
  /** The first one is the way to use with the address there is now. */
  ways: [Way, ...Way[]];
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
  const published = reachOf(address) === "INTERNET";
  const inOrder = (cloud: Way, own: Way): [Way, Way] =>
    published ? [cloud, own] : [own, cloud];
  /** Adding a connector in the settings of an assistant of the cloud. */
  const connector = (title: string, text: string): Way => ({
    id: "connector",
    title,
    fromInternet: true,
    steps: [
      { text, copy: place(url) },
      { text: t("Pulsa para conectarlo.") },
      approve,
    ],
  });
  return [
    {
      id: "claude",
      name: "Claude",
      mark: "spark",
      where: t("Web, escritorio, móvil y terminal"),
      ways: inOrder(
        connector(
          t("En la web, el escritorio y el móvil"),
          t(
            "En los ajustes, abre los conectores y añade uno personalizado con esta dirección:",
          ),
        ),
        {
          id: "terminal",
          title: t("En la terminal o en el editor"),
          fromInternet: false,
          steps: [
            {
              text: t("Pega esto en una terminal:"),
              copy: command(
                `claude mcp add --transport http --scope user ${NAME} ${url}`,
              ),
            },
            {
              text: t("Después pega esta, que abre AKP para iniciar sesión:"),
              copy: command(`claude mcp login ${NAME}`),
            },
            approve,
            { text: t("Abre una sesión nueva: las que ya había no lo ven.") },
          ],
        },
      ),
    },
    {
      id: "chatgpt",
      name: "ChatGPT",
      mark: "knot",
      where: t("Escritorio y terminal"),
      // Its desktop application and its terminal command share the settings.
      ways: [
        {
          id: "desktop",
          title: t("En la aplicación de escritorio"),
          fromInternet: false,
          steps: [
            {
              text: t`En los ajustes, abre los servidores MCP y añade uno por dirección con el nombre ${NAME}:`,
              copy: place(url),
            },
            { text: t("Guarda y pulsa el botón para autenticarte.") },
            approve,
          ],
        },
        {
          id: "terminal",
          title: t("En la terminal"),
          fromInternet: false,
          steps: [
            {
              text: t("Añádelo:"),
              copy: command(`codex mcp add ${NAME} --url ${url}`),
            },
            {
              text: t("Inicia sesión:"),
              copy: command(`codex mcp login ${NAME}`),
            },
            approve,
          ],
        },
      ],
    },
    {
      id: "gemini",
      name: "Gemini",
      mark: "star",
      where: t("Web y terminal"),
      ways: inOrder(
        connector(
          t("En la web"),
          t(
            "En los ajustes, abre las aplicaciones conectadas y añade una personalizada con esta dirección:",
          ),
        ),
        {
          id: "terminal",
          title: t("En la terminal"),
          fromInternet: false,
          steps: [
            {
              text: t("Pega esto en una terminal:"),
              copy: command(
                `gemini mcp add --transport http --scope user ${NAME} ${url}`,
              ),
            },
            {
              text: t`Abre ${"Gemini"} en la terminal y escribe:`,
              copy: place(`/mcp auth ${NAME}`),
            },
            approve,
          ],
        },
      ),
    },
    {
      id: "other",
      name: t("Otro asistente"),
      mark: "link",
      where: t("Cualquiera que hable MCP"),
      ways: [
        {
          id: "address",
          title: t("Por dirección"),
          fromInternet: false,
          steps: [
            {
              text: t("Añade un servidor MCP remoto con esta dirección:"),
              copy: place(url),
            },
            approve,
          ],
        },
        {
          id: "program",
          title: t("Si solo sabe arrancar programas"),
          fromInternet: false,
          steps: [
            {
              text: t("Dale esta orden. Necesita Node 20 o posterior:"),
              copy: command(`npx -y ${cli} mcp --server ${address}`),
            },
            approve,
          ],
        },
      ],
    },
    {
      id: "terminal",
      name: "Terminal",
      mark: "prompt",
      where: t("Para ti, tus guiones y tus agentes"),
      ways: [
        {
          id: "line",
          title: t("Con una sola línea"),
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
        },
        {
          id: "node",
          title: t("Con tu propio Node, versión 20 o posterior"),
          fromInternet: false,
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
      ],
    },
  ];
}
