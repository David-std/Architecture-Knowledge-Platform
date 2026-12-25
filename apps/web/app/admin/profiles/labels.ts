import { localized, t } from "../../../lib/i18n";
import type { Tone } from "../../components/ui";

export const PROFILE_STATUS: Readonly<Record<string, [string, Tone]>> =
  localized(() => ({
    DRAFT: [t("Borrador"), "quiet"],
    VALIDATED: [t("Comprobado, sin activar"), "attention"],
    REVIEW_REQUIRED: [t("Espera revisión"), "attention"],
    ACTIVE: [t("En uso"), "ok"],
    SUPERSEDED: [t("Sustituido"), "quiet"],
    RETIRED: [t("Retirado"), "quiet"],
  }));

export const COMPATIBILITY: Readonly<Record<string, string>> = localized(
  () => ({
    NON_BREAKING: t("No obliga a rehacer nada."),
    REINDEX_REQUIRED: t(
      "Activarlo obliga a actualizar la búsqueda de la base.",
    ),
    RECOMPILE_REQUIRED: t(
      "Activarlo obliga a volver a preparar los documentos.",
    ),
    MIGRATION_REQUIRED: t(
      "Activarlo obliga a adaptar los documentos existentes.",
    ),
    UNSAFE: t("Se considera inseguro activarlo sobre los documentos actuales."),
  }),
);

const RESULTS: Readonly<Record<string, string>> = localized(() => ({
  ADDED: t("Añadido. Ya se puede usar al proponer."),
  NAME_TAKEN: t("Ese nombre ya existe o no tiene ninguna letra. Prueba otro."),
  NOT_SAFE: t(
    "No se ha activado: obligaría a adaptar documentos. Queda en el historial.",
  ),
  CONTEXT_REVISION_CHANGED: t(
    "La base cambió mientras se comprobaba. Vuelve a intentarlo.",
  ),
}));

/** What came of a change; an unknown code is kept in the text. */
export const profileResult = (code: string): { ok: boolean; text: string } => ({
  ok: code === "ADDED",
  text: Object.hasOwn(RESULTS, code)
    ? RESULTS[code]!
    : t`No se pudo añadir (${code}).`,
});
