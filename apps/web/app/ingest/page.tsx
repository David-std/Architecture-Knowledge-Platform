import Link from "next/link";
import { redirect } from "next/navigation";
import { randomUUID } from "node:crypto";
import { akp } from "../../lib/api";
import type { VaultOption } from "../../lib/vault-scope";
import { Empty, PageHeader } from "../components/ui";
import { UploadPanel } from "./upload-panel";

export default async function IngestPage({
  searchParams,
}: {
  searchParams: Promise<{ vaultId?: string }>;
}) {
  const { vaultId: initialVaultId } = await searchParams;
  const response = await akp<{ vaults: VaultOption[] }>("/v1/vaults");
  const vaults = response.vaults ?? [];
  async function submit(formData: FormData) {
    "use server";
    const sourceUri = String(formData.get("sourceUri") ?? "").trim();
    const title = String(formData.get("title") ?? "").trim();
    const mediaType = String(formData.get("mediaType") ?? "").trim();
    const idempotencyKey = String(formData.get("idempotencyKey") ?? "");
    const scope = String(formData.get("scope") ?? "").trim();
    const [spaceId, vaultId] = scope.split(":", 2);
    if (!spaceId || !vaultId) throw new Error("VAULT_SCOPE_REQUIRED");
    const result = await akp<{ jobId: string }>("/v1/ingest", {
      method: "POST",
      headers: { "idempotency-key": idempotencyKey },
      body: JSON.stringify({
        spaceId,
        vaultId,
        sourceUri,
        title: title || undefined,
        mediaType: mediaType || undefined,
        policy: "REVIEW_REQUIRED",
      }),
    });
    redirect(`/jobs/${result.jobId}`);
  }
  return (
    <main>
      <PageHeader
        title="Añadir fuentes"
        description="El original se guarda sin cambios y se lee su contenido. De cada archivo sale una propuesta: nada se publica hasta que una persona la apruebe."
        actions={
          <Link className="button" href="/jobs">
            Ver el procesamiento
          </Link>
        }
      />
      {vaults.length ? (
        <UploadPanel
          vaults={vaults}
          {...(initialVaultId ? { initialVaultId } : {})}
        />
      ) : (
        <Empty>
          Todavía no tienes acceso a ninguna base. Pídeselo a quien administra
          el equipo.
        </Empty>
      )}
      <details className="server-path">
        <summary>Añadir un archivo que ya está en el servidor</summary>
        <p className="muted">
          Para quien administra el servidor. La ruta tiene que existir en el
          servidor, dentro de una carpeta autorizada. Un archivo que solo está
          en tu equipo se sube arriba.
        </p>
        <form action={submit}>
          <input
            type="hidden"
            name="idempotencyKey"
            value={`web-ingest-${randomUUID()}`}
          />
          <label>
            Base de conocimiento
            <select name="scope" required>
              <option value="">Elige una base</option>
              {vaults.map((vault) => (
                <option key={vault.id} value={`${vault.space_id}:${vault.id}`}>
                  {vault.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Ruta en el servidor
            <input
              name="sourceUri"
              required
              placeholder="/data/akp-ingest/oauth-spec.pdf"
            />
            <small>
              La lista de carpetas autorizadas está en la variable
              AKP_INGEST_ROOTS del servidor.
            </small>
          </label>
          <label>
            Título (opcional)
            <input
              name="title"
              placeholder="Especificación de los flujos de autorización"
            />
            <small>Con el que se reconocerá en la lista de fuentes.</small>
          </label>
          <label>
            Tipo de archivo (opcional)
            <input name="mediaType" placeholder="application/pdf" />
            <small>
              Vacío: se deduce del propio archivo. Si lo escribes, usa su código
              MIME.
            </small>
          </label>
          <button type="submit">Añadir desde el servidor</button>
        </form>
      </details>
    </main>
  );
}
