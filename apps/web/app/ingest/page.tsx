import { can } from "../../lib/can";
import { NoAccess } from "../components/if-may";
import { NoBase } from "../components/no-base";
import { t } from "../../lib/i18n";
import Link from "next/link";
import { akpOptional, akpVaults } from "../../lib/api";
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
  const response = await akpVaults<VaultOption>();
  const vaults = response.vaults ?? [];
  const about = initialVaultId ?? response.chosen;
  const sources = await akpOptional<{ sources: SourceRow[] }>(
    `/v1/sources${about ? `?vaultId=${encodeURIComponent(about)}` : ""}`,
  );
  const status = await akpOptional<{
    capabilities?: { audioTranscription?: boolean };
  }>("/v1/status");
  const recent = (sources?.sources ?? [])
    .map((source) => ({ ...source, at: dateText(source.created_at) }))
    .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))
    .slice(0, 6);
  return (
    <main>
      <PageHeader
        title={t("Añadir fuentes")}
        help={t(
          "De cada archivo sale una propuesta. Nada se publica hasta que alguien la apruebe.",
        )}
        actions={
          <Link className="button" href="/jobs">
            {t("Ver el procesamiento")}
          </Link>
        }
      />
      {vaults.length && !(await can("source:write")) ? (
        <NoAccess scene="counter">
          {t(
            "Tu rol permite consultar. Para añadir fuentes, pide el de colaboración.",
          )}
        </NoAccess>
      ) : vaults.length ? (
        <UploadPanel
          vaults={vaults}
          audio={status?.capabilities?.audioTranscription === true}
          {...(initialVaultId ? { initialVaultId } : {})}
        />
      ) : (
        <NoBase scene="counter" />
      )}
      {recent.length ? (
        <Section
          id="ingest-recent"
          title={t("Lo último que se añadió")}
          action={<Link href="/sources">{t("Ver todas")}</Link>}
        >
          <table className="data stack-table">
            <tbody>
              {recent.map((source) => (
                <tr key={source.id}>
                  <td data-label={t("Documento")}>
                    <Link className="cell-title" href={`/sources/${source.id}`}>
                      {source.title ?? t("Fuente sin título")}
                    </Link>
                  </td>
                  <td data-label={t("Tipo")}>
                    {mediaLabel(source.media_type)}
                  </td>
                  <td className="is-number" data-label={t("Añadida")}>
                    {source.at ? timeAgo(source.at) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      ) : null}
    </main>
  );
}
