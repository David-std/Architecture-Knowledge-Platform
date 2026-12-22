import { akp } from "../../lib/api";
import { AuthoringForm } from "./authoring-form";

type Vault = {
  id: string;
  space_id: string;
  vault_key: string;
  name: string;
};

export default async function AuthorPage() {
  const result = await akp<{ vaults: Vault[] }>("/v1/vaults");
  if (!result.vaults.length) {
    return (
      <main>
        <h1>Proponer conocimiento</h1>
        <div className="card">
          No tienes acceso a ninguna base de conocimiento.
        </div>
      </main>
    );
  }

  return (
    <main>
      <p className="muted">
        Escribes un borrador, lo envías a revisión y se publica al aprobarse.
      </p>
      <h1>Proponer conocimiento</h1>
      <AuthoringForm vaults={result.vaults} />
    </main>
  );
}
