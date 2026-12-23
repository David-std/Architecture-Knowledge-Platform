import { localized, t } from "./i18n";
/** What each audited action was, for the people reading the log. */
export const AUDIT_ACTIONS: Readonly<Record<string, string>> = localized(
  () => ({
    "agent_process.create": t("Creó un agente"),
    "agent_process.revoke": t("Revocó un agente"),
    "agent_session.create": t("Creó una sesión de trabajo"),
    "assurance.finding.action.request": t("Pidió actuar sobre un hallazgo"),
    "assurance.finding.status": t("Cambió el estado de un hallazgo"),
    "assurance.run.cancel": t("Canceló una comprobación de calidad"),
    "assurance.run.submit": t("Lanzó los controles de calidad"),
    "audit.export": t("Exportó la auditoría"),
    "contradiction.create": t("Registró una contradicción"),
    "contradiction.resolve": t("Resolvió una contradicción"),
    "decision.capture": t("Registró una decisión"),
    "decision.selection": t("Eligió una alternativa en una decisión"),
    "eval.benchmark": t("Lanzó una evaluación comparativa"),
    "eval.run": t("Lanzó una evaluación"),
    "evidence.raw_export": t("Exportó originales"),
    "index.rebuild": t("Pidió reconstruir la búsqueda"),
    "ingest.cancel": t("Canceló el procesamiento de un documento"),
    "ingest.retry": t("Reintentó el procesamiento de un documento"),
    "ingest.submit": t("Añadió una fuente"),
    "interop.export": t("Exportó conocimiento"),
    "knowledge.invalidate": t("Invalidó conocimiento"),
    "knowledge.propose": t("Propuso un cambio en el conocimiento"),
    "knowledge.verify": t("Verificó conocimiento"),
    "review.agent_decision_denied": t(
      "Se impidió que un agente decidiera una revisión",
    ),
    "review.agent_self_approval_denied": t(
      "Se impidió que un agente aprobara su propia propuesta",
    ),
    "review.person_self_approval_denied": t(
      "Se impidió que una persona aprobara su propia propuesta",
    ),
    "review.approval_recorded": t("Registró una aprobación"),
    "review.approve": t("Aprobó una revisión"),
    "review.comment.create": t("Comentó una revisión"),
    "review.publish": t("Publicó una revisión"),
    "review.publication_conflict": t("Hubo un conflicto al publicar"),
    "review.revise": t("Modificó una propuesta en revisión"),
    "review.rollback": t("Deshizo una publicación"),
    "review.submit": t("Envió una propuesta a revisión"),
    "schema.profile_activate": t("Activó un perfil"),
    "schema.profile_adopt": t("Adoptó un perfil"),
    "schema.profile_dry_run": t("Ensayó un perfil sin aplicarlo"),
    "schema.profile_rollback": t("Volvió a un perfil anterior"),
    "source.classification.decide": t("Decidió los tipos de un documento"),
    "source.retire": t("Retiró una fuente"),
    "source.screening.override": t("Decidió sobre una fuente señalada"),
    "source_connector.provider.register": t("Registró un conector"),
    "source_connector.register": t("Registró un conector"),
    "space.model_role.reset": t("Volvió al modelo predeterminado"),
    "space.model_role.update": t("Cambió el modelo de una tarea"),
    "team.credential.revoke": t("Revocó una credencial"),
    "team.vault_member.access": t("Cambió el acceso de una persona"),
    "team.vault_member.remove": t("Quitó el acceso a una persona"),
    "team_policy.reset": t("Devolvió una política a su valor por defecto"),
    "team_policy.update": t("Cambió una política del equipo"),
    "ticket_write_back.configure": t("Cambió la escritura en tickets"),
    "vault.register": t("Registró una base"),
    "vault.retrieval_settings.update": t("Cambió la búsqueda de una base"),
    "web_session.revoke": t("Cerró una sesión de la consola"),
    "audit.export.preflight": t("Preparó una exportación de la auditoría"),
    "context_fabric.external_ref.upsert": t("Vinculó un trabajo externo"),
    "context_fabric.federation.fanout": t("Consultó otros servidores"),
    "context_fabric.offline_draft.apply": t(
      "Aplicó un borrador hecho sin conexión",
    ),
    "context_fabric.offline_draft.queue": t(
      "Guardó un borrador hecho sin conexión",
    ),
    "context_fabric.peer.revoke": t("Desconectó otro servidor"),
    "context_fabric.peer.upsert": t("Conectó otro servidor"),
    "context_fabric.provider_ref.link": t("Vinculó un ticket"),
    "context_fabric.remote_query.call": t("Consultó otro servidor"),
    "context_fabric.remote_query.serve": t("Respondió a otro servidor"),
    "context_fabric.work_activity.record": t("Anotó actividad en un trabajo"),
    "decision.alternative.add": t("Añadió una alternativa a una decisión"),
    "decision.alternative.decision": t("Valoró una alternativa"),
    "decision.candidate.create": t("Planteó una decisión"),
    "decision.consultation.request": t("Pidió opinión sobre una decisión"),
    "decision.consultation.respond": t("Dio su opinión sobre una decisión"),
    "decision.objection.add": t("Objetó una decisión"),
    "decision.objection.resolve": t("Resolvió una objeción"),
    "error_book.create": t("Registró un error"),
    "error_book.regression_create": t("Creó una prueba para un error"),
    "error_book.resolve": t("Resolvió un error"),
    "interop.import.propose": t("Propuso conocimiento importado"),
    "knowledge.lint": t("Comprobó la calidad del conocimiento"),
    "project.scan": t("Analizó un proyecto"),
    "review.reconcile": t("Reparó una publicación a medias"),
    "review.reject": t("Rechazó una propuesta"),
    "review.request_changes": t("Pidió cambios en una propuesta"),
    "workspace.presence.heartbeat": t("Siguió presente en una sesión"),
    "workspace.bootstrap": t("Preparó una sesión de trabajo"),
    "workspace.claim.acquire": t("Reservó un trabajo"),
    "workspace.claim.handoff": t("Traspasó un trabajo"),
    "workspace.claim.heartbeat": t("Mantuvo la reserva de un trabajo"),
    "workspace.claim.release": t("Liberó un trabajo"),
    "workspace.context.update": t("Actualizó el contexto de una sesión"),
    "workspace.event.append": t("Anotó algo en una sesión"),
    "workspace.handoff.import": t("Importó un traspaso"),
    "workspace.participant.add": t("Añadió un participante a una sesión"),
    "workspace.promotion.request": t("Pidió publicar trabajo de una sesión"),
  }),
);

/** The action in words; one without wording is named by its code. */
export const auditAction = (code: string): string =>
  Object.hasOwn(AUDIT_ACTIONS, code) ? AUDIT_ACTIONS[code]! : t`Acción ${code}`;

/** Kinds of resource worth filtering by. */
export const AUDIT_RESOURCES: Readonly<Record<string, string>> = localized(
  () => ({
    principal: t("Agentes"),
    api_token: t("Tokens de API"),
    vault_member: t("Accesos de personas"),
    team_governance_policy: t("Políticas del equipo"),
    review: t("Revisiones"),
    knowledge_document: t("Conocimiento"),
    source: t("Fuentes"),
    ingest_job: t("Procesamiento"),
    agent_session: t("Sesiones de trabajo"),
    assurance_finding: t("Hallazgos de calidad"),
    source_connector: t("Conectores"),
    vault: t("Bases de conocimiento"),
    web_session: t("Sesiones de la consola"),
  }),
);

/** Pages that can show the resource an event names. */
export function auditResource(
  type: string | null,
  id: string | null,
): string | null {
  if (!id || !/^[0-9a-f-]{36}$/iu.test(id)) return null;
  if (type === "review") return `/reviews/${id}`;
  if (type === "agent_session") return `/sessions/${id}`;
  if (type === "ingest_job") return `/jobs/${id}`;
  return null;
}
