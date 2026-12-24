import { t } from "../../lib/i18n";
import Link from "next/link";
import { akpOptional, akpVaults } from "../../lib/api";
import type { VaultOption } from "../../lib/vault-scope";
import { Empty, PageHeader } from "../components/ui";
import { AskPanel, type Topic } from "./ask-panel";

export default async function AskPage({
  searchParams,
}: {
  searchParams: Promise<{ vaultId?: string; pregunta?: string }>;
}) {
  const { vaultId, pregunta } = await searchParams;
  const { vaults } = await akpVaults<VaultOption>();
  const topics = Object.fromEntries(
    await Promise.all(
      vaults.slice(0, 12).map(async (vault) => {
        const list = await akpOptional<{ documents: Topic[] }>(
          `/v1/vaults/${encodeURIComponent(vault.id)}/documents?limit=6`,
        );
        return [
          vault.id,
          (list?.documents ?? []).map(({ title, type }) => ({ title, type })),
        ] as const;
      }),
    ),
  );
  return (
    <main>
      <PageHeader
        title={t("Preguntar")}
        help={t(
          "Cada afirmación de la respuesta cita el pasaje del que sale. Si los documentos no bastan, no se responde.",
        )}
      />
      {vaults.length === 0 ? (
        <Empty
          action={
            <Link className="button" href="/getting-started">
              {t("Ver los primeros pasos")}
            </Link>
          }
        >
          {t(
            "Todavía no tienes acceso a ninguna base de conocimiento. Pídeselo a quien administra el equipo.",
          )}
        </Empty>
      ) : (
        <AskPanel
          vaults={vaults.map(({ id, name }) => ({ id, name }))}
          topics={topics}
          initialQuestion={(pregunta ?? "").slice(0, 2000)}
          initialVaultId={
            vaults.find((vault) => vault.id === vaultId)?.id ?? vaults[0]!.id
          }
        />
      )}
    </main>
  );
}
