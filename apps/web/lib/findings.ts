/**
 * What a quality finding means for the people using the knowledge. Codes not
 * listed keep the detector's own summary, so nothing is guessed.
 */
const FINDINGS: Readonly<Record<string, [title: string, impact: string]>> = {
  UNGROUNDED_ACTIVE_KNOWLEDGE: [
    "Conocimiento aprobado sin fuente que lo respalde",
    "Se publicó sin enlazar un documento de evidencia, así que no se puede comprobar de dónde sale.",
  ],
  STALE_KNOWLEDGE: [
    "Conocimiento sin revisar hace tiempo",
    "Puede haber quedado anticuado; conviene confirmarlo o retirarlo.",
  ],
  FRESHNESS_STALE: [
    "Conocimiento sin revisar hace tiempo",
    "Puede haber quedado anticuado; conviene confirmarlo o retirarlo.",
  ],
  ORPHAN_ACTIVE_KNOWLEDGE: [
    "Documento sin relación con los demás",
    "Ningún otro documento lo enlaza, así que es difícil llegar a él.",
  ],
  MISSING_RESOLVED_LINK_RELATION: [
    "Un enlace entre documentos no está registrado",
    "La relación existe en el texto, pero no aparece al explorar relaciones.",
  ],
  OPEN_CONTRADICTION: [
    "Dos documentos se contradicen",
    "Una consulta puede encontrar respuestas distintas hasta que se decida cuál vale.",
  ],
  SUPPORTED_TEMPORAL_FACT_CONTRADICTION: [
    "Dos hechos vigentes se contradicen",
    "Ambos tienen respaldo para la misma fecha; alguien debe decidir cuál vale.",
  ],
  SEMANTIC_DUPLICATE_CANDIDATE: [
    "Dos documentos podrían ser el mismo",
    "Si dicen lo mismo, conviene unirlos para no mantener dos versiones.",
  ],
  EXPIRED_WORKSPACE_CLAIM: [
    "Una reserva de trabajo ha vencido",
    "Nadie tiene ya ese trabajo reservado; otra persona o agente puede tomarlo.",
  ],
  STALE_WORKSPACE_HANDOFF: [
    "Un traspaso se escribió con conocimiento anterior",
    "Quien lo reciba debe comprobar si lo que dice sigue siendo válido.",
  ],
  ORPHAN_ACTIVE_WORK: [
    "Una reserva sigue puesta en trabajo ya cerrado",
    "El trabajo terminó o se abandonó, pero sigue reservado; conviene liberar la reserva.",
  ],
  DEPENDENCY_SOURCE_REMOVED: [
    "Se retiró una fuente que se estaba usando",
    "El conocimiento que dependía de ella necesita otra evidencia o una revisión.",
  ],
  DERIVED_SUPPORT_INVALID: [
    "La evidencia de un documento ya no es válida",
    "Su respaldo cambió o se retiró; hay que revisarlo.",
  ],
  CONNECTOR_FRESHNESS_SLA_EXCEEDED: [
    "Un conector lleva demasiado tiempo sin actualizarse",
    "La información de esa herramienta puede estar anticuada.",
  ],
  CONNECTOR_ACL_UNCERTAIN: [
    "No se conocen los permisos de un elemento externo",
    "Mientras tanto se mantiene oculto para no mostrarlo a quien no debe verlo.",
  ],
  CONNECTOR_ACL_FIDELITY_DRIFT: [
    "Cambió cómo un conector informa de los permisos",
    "Revisa el conector antes de confiar en quién puede ver sus elementos.",
  ],
  CONNECTOR_DELETE_NOT_TOMBSTONED: [
    "Un elemento borrado fuera sigue apareciendo aquí",
    "La herramienta externa lo eliminó y AKP todavía no lo ha retirado.",
  ],
  CODE_GRAPH_MISSING: [
    "Falta el mapa del código",
    "Las consultas de impacto y símbolos no pueden responder para ese proyecto.",
  ],
  CODE_GRAPH_STALE: [
    "El mapa del código está anticuado",
    "Las consultas de impacto pueden no incluir los últimos cambios.",
  ],
  CODE_GRAPH_BEHIND_REPOSITORY_HEAD: [
    "El mapa del código va por detrás del repositorio",
    "Las consultas de impacto pueden no incluir los últimos cambios.",
  ],
  GRAPH_PROJECTION_STALE: [
    "El mapa de relaciones está anticuado",
    "Puede no mostrar relaciones recientes.",
  ],
  GRAPH_PROJECTION_FAILED: [
    "No se pudo construir el mapa de relaciones",
    "Se sigue mostrando la última versión válida, si la hay.",
  ],
  GRAPH_ORPHAN_NODE: [
    "Un elemento del mapa no tiene relaciones",
    "Aparece aislado al explorar relaciones.",
  ],
  PROJECTION_REVISION_STALE: [
    "La búsqueda o el mapa van por detrás de lo aprobado",
    "Los últimos cambios aprobados pueden no aparecer todavía.",
  ],
  PROFILE_CHANGED_AFTER_PROJECTION: [
    "El perfil cambió después de preparar la búsqueda",
    "Hay que volver a preparar la búsqueda para que use el perfil actual.",
  ],
  THEMES_BEHIND_ENTITY_GRAPH: [
    "Los temas proceden de un mapa anterior",
    "No habrá respuestas de panorama general hasta volver a detectarlos.",
  ],
  AMBIGUOUS_KNOWLEDGE_IDENTITY: [
    "Varios documentos comparten nombre, ruta o alias",
    "Una consulta por ese nombre puede encontrar el documento equivocado.",
  ],
  GRAPH_REVISION_MISMATCH: [
    "El mapa de relaciones no corresponde a la versión actual",
    "Puede mostrar relaciones que ya no existen o no mostrar las nuevas.",
  ],
  STALE_GRAPH_RELATION: [
    "Una relación procede de otra versión del mapa",
    "Puede que ya no sea cierta.",
  ],
  FORBIDDEN_CROSS_VAULT_EDGE: [
    "Una relación une dos bases sin permiso",
    "Podría dar a conocer algo de una base a quien solo ve la otra.",
  ],
  UNRESOLVED_CODE_BRIDGE_TARGET: [
    "Un documento apunta a código que ya no está en el mapa",
    "El enlace entre la explicación y el código está roto.",
  ],
  TEMPORAL_TRUTH_HEAD_MISMATCH: [
    "El registro de vigencia no coincide con su última versión",
    "Las consultas por fecha pueden no ser fiables hasta corregirlo.",
  ],
  INCOMPATIBLE_VALIDITY_OVERLAP: [
    "Dos hechos incompatibles valen en las mismas fechas",
    "Una consulta por fecha puede devolver cualquiera de los dos.",
  ],
  IMPOSSIBLE_FACT_SUPERSESSION: [
    "Un hecho sustituye a otro que no le corresponde",
    "El historial de ese hecho no es coherente.",
  ],
  STALE_RUNTIME_EVIDENCE: [
    "Los datos de ejecución son antiguos o de otra versión del código",
    "No sirven para afirmar cómo se comporta la versión actual.",
  ],
  CODE_GRAPH_EXTRACTOR_FAILED: [
    "La última lectura del código falló o quedó incompleta",
    "Las consultas de impacto pueden dejar cosas fuera.",
  ],
  CODE_GRAPH_REPO_SHA_MISMATCH: [
    "El mapa del código es de otra versión del repositorio",
    "Las consultas de impacto pueden no corresponder al código actual.",
  ],
  SYNTHESIS_CANDIDATE: [
    "Un tema aparece en varios documentos",
    "Podría merecer un documento que lo resuma.",
  ],
  MULTIPLE_ACTIVE_GRAPH_REVISIONS: [
    "Hay dos mapas de relaciones activos a la vez",
    "No está claro cuál de los dos se está consultando.",
  ],
  UNSUPPORTED_CAUSALITY: [
    "Se afirma una causa sin respaldo",
    "Falta evidencia de que una cosa provoque la otra.",
  ],
};

export function describeFinding(
  code: string,
  summary: string,
): { title: string; impact: string | null } {
  const known = Object.hasOwn(FINDINGS, code) ? FINDINGS[code] : undefined;
  return known
    ? { title: known[0], impact: known[1] }
    : { title: summary, impact: null };
}
