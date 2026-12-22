import { Field } from "../components/field";
import Link from "next/link";
import { redirect } from "next/navigation";
import { randomUUID } from "node:crypto";
import { akp, akpOptional } from "../../lib/api";
import { dateText, mediaLabel } from "../../lib/knowledge-words";
import { timeAgo } from "../../lib/labels";
import type { VaultOption } from "../../lib/vault-scope";
import { Empty, PageHeader, Section } from "../components/ui";
import { UploadPanel } from "./upload-panel";

interface SourceRow {
  id: string;
  title?: string | null;
  media_type?: string | null;
  created_at?: unknown;
}

export default async function IngestPage({
  searchParams,
}: {
  searchParams: Promise<{ vaultId?: string }>;
}) {
  const { vaultId: initialVaultId } = await searchParams;
  const response = await akp<{ vaults: VaultOption[] }>("/v1/vaults");
  const vaults = response.vaults ?? [];
  const sources = await akpOptional<{ sources: SourceRow[] }>("/v1/sources");
  const recent = (sources?.sources ?? [])
    .map((source) => ({ ...source, at: dateText(source.created_at) }))
    .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))
    .slice(0, 6);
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
        help="De cada archivo sale una propuesta. Nada se publica hasta que alguien la apruebe."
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
      {recent.length ? (
        <Section
          id="ingest-recent"
          title="Lo último que se añadió"
          action={<Link href="/sources">Ver todas</Link>}
        >
          <table className="data stack-table">
            <tbody>
              {recent.map((source) => (
                <tr key={source.id}>
                  <td data-label="Documento">
                    <Link className="cell-title" href={`/sources/${source.id}`}>
                      {source.title ?? "Fuente sin título"}
                    </Link>
                  </td>
                  <td data-label="Tipo">{mediaLabel(source.media_type)}</td>
                  <td className="is-number" data-label="Añadida">
                    {source.at ? timeAgo(source.at) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      ) : null}
      <details className="server-path">
        <summary>Añadir un archivo que ya está en el servidor</summary>
        <form action={submit}>
          <input
            type="hidden"
            name="idempotencyKey"
            value={`web-ingest-${randomUUID()}`}
          />
          <Field label="Base de conocimiento">
            <select name="scope" required>
              <option value="">Elige una base</option>
              {vaults.map((vault) => (
                <option key={vault.id} value={`${vault.space_id}:${vault.id}`}>
                  {vault.name}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Ruta en el servidor"
            help="Tiene que existir en el servidor, dentro de una de las carpetas que autoriza AKP_INGEST_ROOTS."
          >
            <input
              name="sourceUri"
              required
              placeholder="/data/akp-ingest/oauth-spec.pdf"
            />
          </Field>
          <Field
            label="Título"
            optional
            help="Con el que se reconocerá en la lista de fuentes."
          >
            <input name="title" maxLength={200} />
          </Field>
          <Field label="Tipo de archivo">
            <select name="mediaType" defaultValue="">
              <option value="">El que indique el archivo</option>
              <option value="application/pdf">PDF</option>
              <option value="application/vnd.openxmlformats-officedocument.wordprocessingml.document">
                Word
              </option>
              <option value="application/vnd.openxmlformats-officedocument.presentationml.presentation">
                PowerPoint
              </option>
              <option value="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet">
                Excel
              </option>
              <option value="text/markdown">Markdown</option>
              <option value="text/plain">Texto</option>
              <option value="text/html">HTML</option>
              <option value="text/csv">CSV</option>
              <option value="image/png">Imagen PNG</option>
              <option value="image/jpeg">Imagen JPEG</option>
            </select>
          </Field>
          <button type="submit">Añadir desde el servidor</button>
        </form>
      </details>
    </main>
  );
}
