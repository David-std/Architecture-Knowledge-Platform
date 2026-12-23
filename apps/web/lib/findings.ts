import { localized, t } from "./i18n";
/**
 * What a quality finding means for the people using the knowledge. Codes not
 * listed keep the detector's own summary, so nothing is guessed.
 */
const FINDINGS: Readonly<Record<string, [title: string, impact: string]>> =
  localized(() => ({
    UNGROUNDED_ACTIVE_KNOWLEDGE: [
      t("Conocimiento aprobado sin fuente que lo respalde"),
      t(
        "Se publicó sin enlazar un documento de evidencia, así que no se puede comprobar de dónde sale.",
      ),
    ],
    STALE_KNOWLEDGE: [
      t("Conocimiento sin revisar hace tiempo"),
      t("Puede haber quedado anticuado; conviene confirmarlo o retirarlo."),
    ],
    FRESHNESS_STALE: [
      t("Conocimiento sin revisar hace tiempo"),
      t("Puede haber quedado anticuado; conviene confirmarlo o retirarlo."),
    ],
    ORPHAN_ACTIVE_KNOWLEDGE: [
      t("Documento sin relación con los demás"),
      t("Ningún otro documento lo enlaza, así que es difícil llegar a él."),
    ],
    MISSING_RESOLVED_LINK_RELATION: [
      t("Un enlace entre documentos no está registrado"),
      t(
        "La relación existe en el texto, pero no aparece al explorar relaciones.",
      ),
    ],
    OPEN_CONTRADICTION: [
      t("Dos documentos se contradicen"),
      t(
        "Una consulta puede encontrar respuestas distintas hasta que se decida cuál vale.",
      ),
    ],
    SUPPORTED_TEMPORAL_FACT_CONTRADICTION: [
      t("Dos hechos vigentes se contradicen"),
      t(
        "Ambos tienen respaldo para la misma fecha; alguien debe decidir cuál vale.",
      ),
    ],
    SEMANTIC_DUPLICATE_CANDIDATE: [
      t("Dos documentos podrían ser el mismo"),
      t("Si dicen lo mismo, conviene unirlos para no mantener dos versiones."),
    ],
    EXPIRED_WORKSPACE_CLAIM: [
      t("Una reserva de trabajo ha vencido"),
      t(
        "Nadie tiene ya ese trabajo reservado; otra persona o agente puede tomarlo.",
      ),
    ],
    STALE_WORKSPACE_HANDOFF: [
      t("Un traspaso se escribió con conocimiento anterior"),
      t("Quien lo reciba debe comprobar si lo que dice sigue siendo válido."),
    ],
    ORPHAN_ACTIVE_WORK: [
      t("Una reserva sigue puesta en trabajo ya cerrado"),
      t(
        "El trabajo terminó o se abandonó, pero sigue reservado; conviene liberar la reserva.",
      ),
    ],
    DEPENDENCY_SOURCE_REMOVED: [
      t("Se retiró una fuente que se estaba usando"),
      t(
        "El conocimiento que dependía de ella necesita otra evidencia o una revisión.",
      ),
    ],
    DERIVED_SUPPORT_INVALID: [
      t("La evidencia de un documento ya no es válida"),
      t("Su respaldo cambió o se retiró; hay que revisarlo."),
    ],
    CONNECTOR_FRESHNESS_SLA_EXCEEDED: [
      t("Un conector lleva demasiado tiempo sin actualizarse"),
      t("La información de esa herramienta puede estar anticuada."),
    ],
    CONNECTOR_ACL_UNCERTAIN: [
      t("No se conocen los permisos de un elemento externo"),
      t(
        "Mientras tanto se mantiene oculto para no mostrarlo a quien no debe verlo.",
      ),
    ],
    CONNECTOR_ACL_FIDELITY_DRIFT: [
      t("Cambió cómo un conector informa de los permisos"),
      t(
        "Revisa el conector antes de confiar en quién puede ver sus elementos.",
      ),
    ],
    CONNECTOR_DELETE_NOT_TOMBSTONED: [
      t("Un elemento borrado fuera sigue apareciendo aquí"),
      t("La herramienta externa lo eliminó y AKP todavía no lo ha retirado."),
    ],
    CODE_GRAPH_MISSING: [
      t("Falta el mapa del código"),
      t(
        "Las consultas de impacto y símbolos no pueden responder para ese proyecto.",
      ),
    ],
    CODE_GRAPH_STALE: [
      t("El mapa del código está anticuado"),
      t("Las consultas de impacto pueden no incluir los últimos cambios."),
    ],
    CODE_GRAPH_BEHIND_REPOSITORY_HEAD: [
      t("El mapa del código va por detrás del repositorio"),
      t("Las consultas de impacto pueden no incluir los últimos cambios."),
    ],
    GRAPH_PROJECTION_STALE: [
      t("El mapa de relaciones está anticuado"),
      t("Puede no mostrar relaciones recientes."),
    ],
    GRAPH_PROJECTION_FAILED: [
      t("No se pudo construir el mapa de relaciones"),
      t("Se sigue mostrando la última versión válida, si la hay."),
    ],
    GRAPH_ORPHAN_NODE: [
      t("Un elemento del mapa no tiene relaciones"),
      t("Aparece aislado al explorar relaciones."),
    ],
    PROJECTION_REVISION_STALE: [
      t("La búsqueda o el mapa van por detrás de lo aprobado"),
      t("Los últimos cambios aprobados pueden no aparecer todavía."),
    ],
    PROFILE_CHANGED_AFTER_PROJECTION: [
      t("El perfil cambió después de preparar la búsqueda"),
      t("Hay que volver a preparar la búsqueda para que use el perfil actual."),
    ],
    THEMES_BEHIND_ENTITY_GRAPH: [
      t("Los temas proceden de un mapa anterior"),
      t("No habrá respuestas de panorama general hasta volver a detectarlos."),
    ],
    AMBIGUOUS_KNOWLEDGE_IDENTITY: [
      t("Varios documentos comparten nombre, ruta o alias"),
      t("Una consulta por ese nombre puede encontrar el documento equivocado."),
    ],
    GRAPH_REVISION_MISMATCH: [
      t("El mapa de relaciones no corresponde a la versión actual"),
      t("Puede mostrar relaciones que ya no existen o no mostrar las nuevas."),
    ],
    STALE_GRAPH_RELATION: [
      t("Una relación procede de otra versión del mapa"),
      t("Puede que ya no sea cierta."),
    ],
    FORBIDDEN_CROSS_VAULT_EDGE: [
      t("Una relación une dos bases sin permiso"),
      t("Podría dar a conocer algo de una base a quien solo ve la otra."),
    ],
    UNRESOLVED_CODE_BRIDGE_TARGET: [
      t("Un documento apunta a código que ya no está en el mapa"),
      t("El enlace entre la explicación y el código está roto."),
    ],
    TEMPORAL_TRUTH_HEAD_MISMATCH: [
      t("El registro de vigencia no coincide con su última versión"),
      t("Las consultas por fecha pueden no ser fiables hasta corregirlo."),
    ],
    INCOMPATIBLE_VALIDITY_OVERLAP: [
      t("Dos hechos incompatibles valen en las mismas fechas"),
      t("Una consulta por fecha puede devolver cualquiera de los dos."),
    ],
    IMPOSSIBLE_FACT_SUPERSESSION: [
      t("Un hecho sustituye a otro que no le corresponde"),
      t("El historial de ese hecho no es coherente."),
    ],
    STALE_RUNTIME_EVIDENCE: [
      t("Los datos de ejecución son antiguos o de otra versión del código"),
      t("No sirven para afirmar cómo se comporta la versión actual."),
    ],
    CODE_GRAPH_EXTRACTOR_FAILED: [
      t("La última lectura del código falló o quedó incompleta"),
      t("Las consultas de impacto pueden dejar cosas fuera."),
    ],
    CODE_GRAPH_REPO_SHA_MISMATCH: [
      t("El mapa del código es de otra versión del repositorio"),
      t("Las consultas de impacto pueden no corresponder al código actual."),
    ],
    SYNTHESIS_CANDIDATE: [
      t("Un tema aparece en varios documentos"),
      t("Podría merecer un documento que lo resuma."),
    ],
    MULTIPLE_ACTIVE_GRAPH_REVISIONS: [
      t("Hay dos mapas de relaciones activos a la vez"),
      t("No está claro cuál de los dos se está consultando."),
    ],
    UNSUPPORTED_CAUSALITY: [
      t("Se afirma una causa sin respaldo"),
      t("Falta evidencia de que una cosa provoque la otra."),
    ],
  }));

export function describeFinding(
  code: string,
  summary: string,
): { title: string; impact: string | null } {
  const known = Object.hasOwn(FINDINGS, code) ? FINDINGS[code] : undefined;
  return known
    ? { title: known[0], impact: known[1] }
    : { title: summary, impact: null };
}
