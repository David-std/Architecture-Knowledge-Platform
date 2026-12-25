import { can } from "../../lib/can";
import { NoAccess } from "../components/if-may";
import { NoBase } from "../components/no-base";
import { t } from "../../lib/i18n";
import { knownReferences } from "../../lib/known-references";
import { akpVaults } from "../../lib/api";
import { Empty, PageHeader } from "../components/ui";
import { AuthoringForm } from "./authoring-form";

type Vault = {
  id: string;
  space_id: string;
  vault_key: string;
  name: string;
};

export default async function AuthorPage() {
  const result = await akpVaults<Vault>();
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
        title={t("Escribir un documento")}
        help={t(
          "Un documento nuevo o corregido. Nadie lo cita hasta que se apruebe.",
        )}
      />
      {result.vaults.length && !(await can("knowledge:propose")) ? (
        <NoAccess scene="workshop">
          {t(
            "Tu rol permite consultar. Para proponer documentos, pide el de colaboración.",
          )}
        </NoAccess>
      ) : result.vaults.length ? (
        <AuthoringForm vaults={result.vaults} known={known} />
      ) : (
        <NoBase scene="workshop" />
      )}
    </main>
  );
}
