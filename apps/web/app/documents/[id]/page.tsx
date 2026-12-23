import { t } from "../../../lib/i18n";
import { RawData } from "../../components/raw-data";
import Link from "next/link";
import {
  Authority,
  PageHeader,
  Status,
  TechDetails,
} from "../../components/ui";
import { isReviewed, trustLabel } from "../../../lib/answer";
import { akpPage } from "../../../lib/api";
import {
  dateText,
  documentTypeLabel,
  relationLabel,
  validityState,
} from "../../../lib/knowledge-words";
import { dateTimeLabel } from "../../../lib/labels";
import { readDocument } from "../../../lib/proposal-text";
import { DocumentText } from "./document-text";

interface DocumentRelation {
  id: string;
  relation_type: string;
  direction: "outgoing" | "incoming";
  title: string;
  type: string;
  path: string;
}

interface KnowledgeDocument {
  id: string;
  vault_id?: string;
  title: string;
  type: string;
  trust_tier: string;
  lifecycle?: string;
  refresh_status?: string;
  path: string;
  external_id?: string | null;
  current_revision?: string | null;
  updated_at?: unknown;
  body: string;
  relations?: DocumentRelation[];
}

export default async function DocumentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const document = await akpPage<KnowledgeDocument>(
    `/v1/documents/${encodeURIComponent(id)}`,
  );
  const content = readDocument(document.body ?? "");
  const validity = document.lifecycle
    ? validityState(document.lifecycle, document.refresh_status)
    : null;
  const updated = dateText(document.updated_at);
  const relations = document.relations ?? [];
  const reviewed = isReviewed(document.trust_tier);
  return (
    <main>
      <PageHeader
        title={document.title}
        state={
          <>
            <Authority
              kind={reviewed ? "approved" : "draft"}
              label={reviewed ? undefined : trustLabel(document.trust_tier)}
            />
            {validity ? (
              <Status tone={validity.tone}>{validity.label}</Status>
            ) : null}
            <span>{documentTypeLabel(document.type)}</span>
            {updated ? (
              <span>
                {t("Actualizado el ")}
                {dateTimeLabel(updated)}
              </span>
            ) : null}
          </>
        }
      />
      <div className="reading">
        <DocumentText document={content} title={document.title} />
        <aside
          className="side-panel"
          aria-label={t("Relaciones y datos del documento")}
        >
          <h2>{t("Relaciones")}</h2>
          {relations.length ? (
            <ul className="reading-links">
              {relations.map((relation) => (
                <li
                  key={`${relation.direction}-${relation.relation_type}-${relation.id}`}
                >
                  {relation.direction === "outgoing"
                    ? `${relationLabel(relation.relation_type)} `
                    : null}
                  <Link href={`/documents/${encodeURIComponent(relation.id)}`}>
                    {relation.title}
                  </Link>
                  {relation.direction === "incoming"
                    ? t` ${relationLabel(relation.relation_type)} este documento`
                    : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">
              {t("Ningún documento está enlazado con este.")}
            </p>
          )}
          {document.vault_id ? (
            <p>
              <Link
                href={`/graph?vaultId=${encodeURIComponent(document.vault_id)}`}
              >
                {t("Explorar las relaciones de la base")}
              </Link>
            </p>
          ) : null}
          <h2>{t("Dónde está")}</h2>
          <p className="muted">
            <code>{document.path}</code>
          </p>
          <TechDetails
            items={[
              [t("Identificador"), document.id],
              [t("Código del documento"), document.external_id],
              [t("Versión"), document.current_revision],
              [t("Tipo"), document.type],
              [t("Confianza"), document.trust_tier],
            ]}
          >
            <RawData
              name={t("Texto guardado")}
              file="documento.md"
              value={document.body}
            />
            {relations.length ? (
              <RawData
                name={t("Relaciones")}
                file="relaciones.json"
                value={JSON.stringify(relations, null, 2)}
              />
            ) : null}
          </TechDetails>
        </aside>
      </div>
    </main>
  );
}
