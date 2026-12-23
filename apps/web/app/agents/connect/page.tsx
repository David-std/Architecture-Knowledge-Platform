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
        help={t(
          "Tu asistente trabajará en AKP como un agente tuyo: lee, propone y añade fuentes, y nunca puede más que tú. Lo apruebas una vez y lo desconectas cuando quieras.",
        )}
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
      {reach === "INTERNET" ? null : (
        <p className="muted setup-reach">
          {reach === "COMPUTER"
            ? t(
                "Esta dirección solo funciona en este ordenador. Cuando AKP se publique, aquí aparecerá la suya.",
              )
            : t(
                "Esta dirección funciona en tu red. Desde fuera hará falta un dominio con HTTPS.",
              )}
        </p>
      )}
    </main>
  );
}
