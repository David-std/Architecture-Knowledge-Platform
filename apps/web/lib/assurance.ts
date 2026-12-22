/** Wording for the quality checks: detectors, runs and proposed actions. */
export const DETECTOR_LABELS: Readonly<Record<string, string>> = {
  GROUNDING: "Respaldo en fuentes",
  FRESHNESS: "Vigencia del contenido",
  CONTRADICTION: "Contradicciones",
  DUPLICATE_IDENTITY: "Duplicados",
  GRAPH_HEALTH: "Estado del mapa de relaciones",
  TEMPORAL_CONSISTENCY: "Coherencia de fechas",
  CODE_GRAPH_FRESHNESS: "Vigencia del mapa del código",
  LINK_GAP: "Enlaces entre documentos",
  SYNTHESIS_CANDIDATE: "Temas para resumir",
  ACCESS_BOUNDARY: "Límites de acceso",
  CONNECTOR_DELETION: "Borrados en conectores",
  CONNECTOR_FRESHNESS: "Vigencia de conectores",
  CONNECTOR_ACL_DRIFT: "Permisos de conectores",
  GRAPH_DISAGREEMENT: "Versiones del mapa de relaciones",
  ORPHAN_WORK: "Trabajo sin responsable",
  EXPIRED_CLAIM: "Reservas vencidas",
  STALE_HANDOFF: "Traspasos con conocimiento anterior",
  UNSUPPORTED_CAUSALITY: "Causas sin respaldo",
};

export const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  GROUNDING: "Respaldo",
  FRESHNESS: "Vigencia",
  CONTRADICTION: "Contradicciones",
  IDENTITY: "Duplicados",
  GRAPH_HEALTH: "Mapa de relaciones",
  TEMPORAL_CONSISTENCY: "Fechas",
  CODE_GRAPH_FRESHNESS: "Mapa del código",
  LINK_GAP: "Enlaces",
  SYNTHESIS_CANDIDATE: "Temas para resumir",
  ACCESS_BOUNDARY: "Accesos",
  CONNECTOR: "Conectores",
  WORKSPACE: "Trabajo en equipo",
  WORK_GRAPH: "Relaciones de trabajo",
};

export const RUN_TRIGGER: Readonly<Record<string, string>> = {
  MANUAL: "Pedida por una persona",
  SCHEDULED: "Programada",
  SOURCE_CHANGE: "Cambió una fuente",
  INDEX_CHANGE: "Se actualizó la búsqueda",
  CONNECTOR_EVENT: "Llegó un cambio de un conector",
};

/**
 * What a proposed action is for. Requesting one leaves a record on the
 * finding; it does not start the work.
 */
export const FINDING_ACTIONS: Readonly<
  Record<string, { next: string; button: string }>
> = {
  PROMOTION: {
    next: "Alguien debe proponer un cambio en el conocimiento y pasarlo por revisión.",
    button: "Solicitar propuesta de cambio",
  },
  RECOMPILE: {
    next: "Hay que volver a preparar el documento a partir de una fuente que lo respalde o lo actualice.",
    button: "Solicitar nueva preparación",
  },
  REINDEX: {
    next: "Hay que actualizar la búsqueda o el mapa afectado.",
    button: "Solicitar actualización",
  },
  REVIEW: {
    next: "Una persona debe revisarlo.",
    button: "",
  },
};

export const wording = (
  labels: Readonly<Record<string, string>>,
  code: string,
): string => (Object.hasOwn(labels, code) ? labels[code]! : code);
