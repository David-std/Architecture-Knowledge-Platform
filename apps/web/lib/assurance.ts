import { localized, t } from "./i18n";
/** Wording for the quality checks: detectors, runs and proposed actions. */
export const DETECTOR_LABELS: Readonly<Record<string, string>> = localized(
  () => ({
    GROUNDING: t("Respaldo en fuentes"),
    FRESHNESS: t("Vigencia del contenido"),
    CONTRADICTION: t("Contradicciones"),
    DUPLICATE_IDENTITY: t("Duplicados"),
    GRAPH_HEALTH: t("Estado del mapa de relaciones"),
    TEMPORAL_CONSISTENCY: t("Coherencia de fechas"),
    CODE_GRAPH_FRESHNESS: t("Vigencia del mapa del código"),
    LINK_GAP: t("Enlaces entre documentos"),
    SYNTHESIS_CANDIDATE: t("Temas para resumir"),
    ACCESS_BOUNDARY: t("Límites de acceso"),
    CONNECTOR_DELETION: t("Borrados en conectores"),
    CONNECTOR_FRESHNESS: t("Vigencia de conectores"),
    CONNECTOR_ACL_DRIFT: t("Permisos de conectores"),
    GRAPH_DISAGREEMENT: t("Versiones del mapa de relaciones"),
    ORPHAN_WORK: t("Trabajo sin responsable"),
    EXPIRED_CLAIM: t("Reservas vencidas"),
    STALE_HANDOFF: t("Traspasos con conocimiento anterior"),
    UNSUPPORTED_CAUSALITY: t("Causas sin respaldo"),
  }),
);

export const CATEGORY_LABELS: Readonly<Record<string, string>> = localized(
  () => ({
    GROUNDING: t("Respaldo"),
    FRESHNESS: t("Vigencia"),
    CONTRADICTION: t("Contradicciones"),
    IDENTITY: t("Duplicados"),
    GRAPH_HEALTH: t("Mapa de relaciones"),
    TEMPORAL_CONSISTENCY: t("Fechas"),
    CODE_GRAPH_FRESHNESS: t("Mapa del código"),
    LINK_GAP: t("Enlaces"),
    SYNTHESIS_CANDIDATE: t("Temas para resumir"),
    ACCESS_BOUNDARY: t("Accesos"),
    CONNECTOR: t("Conectores"),
    WORKSPACE: t("Trabajo en equipo"),
    WORK_GRAPH: t("Relaciones de trabajo"),
  }),
);

export const RUN_TRIGGER: Readonly<Record<string, string>> = localized(() => ({
  MANUAL: t("Pedida por una persona"),
  SCHEDULED: t("Programada"),
  SOURCE_CHANGE: t("Cambió una fuente"),
  INDEX_CHANGE: t("Se actualizó la búsqueda"),
  CONNECTOR_EVENT: t("Llegó un cambio de un conector"),
}));

/**
 * What a proposed action is for. Requesting one leaves a record on the
 * finding; it does not start the work.
 */
export const FINDING_ACTIONS: Readonly<
  Record<string, { next: string; button: string }>
> = localized(() => ({
  PROMOTION: {
    next: t(
      "Alguien debe proponer un cambio en el conocimiento y pasarlo por revisión.",
    ),
    button: t("Solicitar propuesta de cambio"),
  },
  RECOMPILE: {
    next: t(
      "Hay que volver a preparar el documento a partir de una fuente que lo respalde o lo actualice.",
    ),
    button: t("Solicitar nueva preparación"),
  },
  REINDEX: {
    next: t("Hay que actualizar la búsqueda o el mapa afectado."),
    button: t("Solicitar actualización"),
  },
  REVIEW: {
    next: t("Una persona debe revisarlo."),
    button: "",
  },
}));

export const wording = (
  labels: Readonly<Record<string, string>>,
  code: string,
): string => (Object.hasOwn(labels, code) ? labels[code]! : code);
