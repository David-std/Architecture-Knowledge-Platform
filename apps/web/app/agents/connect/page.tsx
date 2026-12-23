import { headers } from "next/headers";
import Link from "next/link";
import { assistants, reachOf } from "../../../lib/assistants";
import { akpOptional } from "../../../lib/api";
import { t } from "../../../lib/i18n";
import { consoleAddress } from "../../../lib/pass-through";
import { PageHeader } from "../../components/ui";
import { AssistantChooser } from "./chooser";

export default async function ConnectAssistantPage() {
  const [asked, connected] = await Promise.all([
    headers(),
    akpOptional<{ connections: Array<{ id: string }> }>("/v1/connections"),
  ]);
  const address = consoleAddress(asked);
  const reach = reachOf(address);
  return (
    <main>
      <PageHeader
        title={t("Conecta tu asistente")}
        help={
          <>
            {t(
              "Tu asistente trabajará en AKP como un agente tuyo: lee, propone y añade fuentes, y nunca puede más que tú. Lo apruebas una vez y lo desconectas cuando quieras.",
            )}
            {reach === "INTERNET"
              ? null
              : ` ${
                  reach === "COMPUTER"
                    ? t(
                        "La dirección de ahora solo funciona en este ordenador.",
                      )
                    : t("La dirección de ahora solo funciona en tu red.")
                }`}
          </>
        }
        actions={
          <Link className="button" href="/agents">
            {t("Ver las conectadas")}
          </Link>
        }
      />
      <AssistantChooser
        assistants={assistants(address)}
        published={reach === "INTERNET"}
        detected={
          /windows/iu.test(asked.get("user-agent") ?? "") ? "windows" : "unix"
        }
        known={(connected?.connections ?? []).map(({ id }) => id)}
      />
    </main>
  );
}
