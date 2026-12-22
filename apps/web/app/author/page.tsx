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
  return (
    <main>
      <PageHeader
        title="Proponer conocimiento"
        description="Un documento nuevo o corregido. Nadie lo cita hasta que se apruebe."
      />
      {result.vaults.length ? (
        <AuthoringForm vaults={result.vaults} />
      ) : (
        <Empty>
          Todavía no tienes acceso a ninguna base. Pídeselo a quien administra
          el equipo.
        </Empty>
      )}
    </main>
  );
}
