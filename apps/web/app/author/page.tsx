import { t } from "../../lib/i18n";
import { knownReferences } from "../../lib/known-references";
import { akp } from "../../lib/api";
import { Empty, PageHeader } from "../components/ui";
import { AuthoringForm } from "./authoring-form";

type Vault = {
  id: string;
  space_id: string;
  vault_key: string;
  name: string;
};

export default async function AuthorPage() {
  const result = await akp<{ vaults: Vault[] }>("/v1/vaults");
  const known = Object.fromEntries(
    await Promise.all(
      result.vaults.map(
        async (vault) => [vault.id, await knownReferences(vault.id)] as const,
      ),
    ),
  );
  return (
    <main>
      <PageHeader
        title={t("Proponer conocimiento")}
        help={t(
          "Un documento nuevo o corregido. Nadie lo cita hasta que se apruebe.",
        )}
      />
      {result.vaults.length ? (
        <AuthoringForm vaults={result.vaults} known={known} />
      ) : (
        <Empty>
          {t(
            "Todavía no tienes acceso a ninguna base. Pídeselo a quien administra el equipo.",
          )}
        </Empty>
      )}
    </main>
  );
}
