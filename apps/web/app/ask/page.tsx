import { akp } from "../../lib/api";
import type { VaultOption } from "../../lib/vault-scope";
import { AskPanel } from "./ask-panel";

export default async function AskPage({
  searchParams,
}: {
  searchParams: Promise<{ vaultId?: string }>;
}) {
  const { vaultId } = await searchParams;
  const { vaults } = await akp<{ vaults: VaultOption[] }>("/v1/vaults");
  return (
    <main id="main-content" className="ask-page">
      <header className="ask-header">
        <h1>Preguntar</h1>
        <p>
          Cada afirmación de la respuesta cita el tramo exacto del documento del
          que sale. Si las fuentes no bastan, no se responde.
        </p>
      </header>
      {vaults.length === 0 ? (
        <p className="ask-empty">
          No tienes acceso a ninguna base de conocimiento todavía.
        </p>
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
