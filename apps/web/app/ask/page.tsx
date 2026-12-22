import Link from "next/link";
import { akp } from "../../lib/api";
import type { VaultOption } from "../../lib/vault-scope";
import { Empty, PageHeader } from "../components/ui";
import { AskPanel } from "./ask-panel";

export default async function AskPage({
  searchParams,
}: {
  searchParams: Promise<{ vaultId?: string }>;
}) {
  const { vaultId } = await searchParams;
  const { vaults } = await akp<{ vaults: VaultOption[] }>("/v1/vaults");
  return (
    <main>
      <PageHeader
        title="Preguntar"
        description="Cada afirmación de la respuesta cita el pasaje del que sale. Si los documentos no bastan, no se responde."
      />
      {vaults.length === 0 ? (
        <Empty
          action={
            <Link className="button" href="/getting-started">
              Ver los primeros pasos
            </Link>
          }
        >
          Todavía no tienes acceso a ninguna base de conocimiento. Pídeselo a
          quien administra el equipo.
        </Empty>
      ) : (
        <AskPanel
          vaults={vaults.map(({ id, name }) => ({ id, name }))}
          initialVaultId={
            vaults.find((vault) => vault.id === vaultId)?.id ?? vaults[0]!.id
          }
        />
      )}
    </main>
  );
}
