import { localized, t } from "../../lib/i18n";

const REFUSALS: Readonly<Record<string, string>> = localized(() => ({
  NOTHING_CHANGED: t("No has cambiado nada."),
  DRAFT_VALIDATION_FAILED: t("El texto tiene algo que corregir."),
  REVIEW_NOT_REVISABLE: t(
    "Ya no se puede corregir: otra persona la decidió, o no la propusiste tú.",
  ),
  REVIEW_REVISION_CONFLICT: t(
    "Alguien la corrigió mientras tanto. Vuelve a abrirla para ver cómo quedó.",
  ),
  PATH_SCOPE_DENIED: t("Tu acceso no llega a este documento."),
  DOCUMENT_ID_CHANGED: t("El id de un documento aprobado no se puede cambiar."),
}));

export const correctionRefusal = (code: string): string =>
  REFUSALS[code] ?? t`No se pudo enviar (${code}). Tu texto sigue aquí.`;
