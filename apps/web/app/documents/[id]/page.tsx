import Link from "next/link";
import {
  Authority,
  Empty,
  PageHeader,
  Row,
  Rows,
  Section,
  Status,
  TechDetails,
} from "../../components/ui";
import { isReviewed, trustLabel } from "../../../lib/answer";
import { akp } from "../../../lib/api";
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
  const document = await akp<KnowledgeDocument>(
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
              <span>Actualizado el {dateTimeLabel(updated)}</span>
            ) : null}
          </>
        }
      />
      <DocumentText document={content} title={document.title} />
      <Section
        id="document-relations"
        title={`Relaciones (${relations.length})`}
        action={
          document.vault_id ? (
            <Link
              href={`/graph?vaultId=${encodeURIComponent(document.vault_id)}`}
            >
              Explorar las relaciones de la base
            </Link>
          ) : null
        }
      >
        {relations.length ? (
          <Rows>
            {relations.map((relation) => (
              <Row
                key={`${relation.direction}-${relation.relation_type}-${relation.id}`}
                title={
                  <Link href={`/documents/${encodeURIComponent(relation.id)}`}>
                    {relation.title}
                  </Link>
                }
                summary={
                  relation.direction === "outgoing"
                    ? `Este documento ${relationLabel(relation.relation_type)} «${relation.title}».`
                    : `«${relation.title}» ${relationLabel(relation.relation_type)} este documento.`
                }
                meta={[documentTypeLabel(relation.type)]}
              />
            ))}
          </Rows>
        ) : (
          <Empty>
            Ningún otro documento está enlazado con este. Las relaciones salen
            de los enlaces y campos que declaran los propios documentos.
          </Empty>
        )}
      </Section>
      <TechDetails
        items={[
          ["Ruta", document.path],
          ["Identificador", document.id],
          ["Código del documento", document.external_id],
          ["Versión", document.current_revision],
          ["Tipo", document.type],
          ["Confianza", document.trust_tier],
        ]}
      />
      <TechDetails summary="Texto completo tal como está guardado">
        <pre>{document.body}</pre>
      </TechDetails>
      {relations.length ? (
        <TechDetails summary="Relaciones con su origen">
          <pre>{JSON.stringify(relations, null, 2)}</pre>
        </TechDetails>
      ) : null}
    </main>
  );
}
