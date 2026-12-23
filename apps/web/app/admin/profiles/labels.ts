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
