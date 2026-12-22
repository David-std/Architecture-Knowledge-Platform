import type { Tone } from "../../components/ui";

export const PROFILE_STATUS: Readonly<Record<string, [string, Tone]>> = {
  DRAFT: ["Borrador", "quiet"],
  VALIDATED: ["Comprobado, sin activar", "attention"],
  REVIEW_REQUIRED: ["Espera revisión", "attention"],
  ACTIVE: ["En uso", "ok"],
  SUPERSEDED: ["Sustituido", "quiet"],
  RETIRED: ["Retirado", "quiet"],
};

export const COMPATIBILITY: Readonly<Record<string, string>> = {
  NON_BREAKING: "No obliga a rehacer nada.",
  REINDEX_REQUIRED: "Activarlo obliga a actualizar la búsqueda de la base.",
  RECOMPILE_REQUIRED: "Activarlo obliga a volver a preparar los documentos.",
  MIGRATION_REQUIRED: "Activarlo obliga a adaptar los documentos existentes.",
  UNSAFE: "Se considera inseguro activarlo sobre los documentos actuales.",
};
