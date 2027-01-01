import { InBase } from "../../../components/base-menu";
import { PageHeader } from "../../../components/ui";
import { akpPage } from "../../../../lib/api";
import { t } from "../../../../lib/i18n";
import { CorrectForm } from "../../../author/correct-form";
import { nameOf } from "../../../author/file-text";

/** An approved document with another text: it changes when it is approved. */
export default async function CorrectDocumentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const id = encodeURIComponent((await params).id);
  const file = await akpPage<{
    path: string;
    content: string;
    spaceId: string;
    vaultId: string;
  }>(`/v1/documents/${id}/file`);
  return (
    <main>
      <InBase id={file.vaultId} />
      <PageHeader
        title={t("Corregir el documento")}
        description={nameOf(file.content, file.path)}
        help={t("Lo aprobado sigue igual hasta que alguien apruebe el cambio.")}
      />
      <CorrectForm
        files={[{ path: file.path, content: file.content }]}
        back={`/documents/${id}`}
        base={{ spaceId: file.spaceId, vaultId: file.vaultId }}
      />
    </main>
  );
}
