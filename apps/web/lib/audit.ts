/** What each audited action was, for the people reading the log. */
export const AUDIT_ACTIONS: Readonly<Record<string, string>> = {
  "agent_process.create": "Creó un agente",
  "agent_process.revoke": "Revocó un agente",
  "agent_session.create": "Creó una sesión de trabajo",
  "assurance.finding.action.request": "Pidió actuar sobre un hallazgo",
  "assurance.finding.status": "Cambió el estado de un hallazgo",
  "assurance.run.cancel": "Canceló una comprobación de calidad",
  "assurance.run.submit": "Lanzó los controles de calidad",
  "audit.export": "Exportó la auditoría",
  "contradiction.create": "Registró una contradicción",
  "contradiction.resolve": "Resolvió una contradicción",
  "decision.capture": "Registró una decisión",
  "decision.selection": "Eligió una alternativa en una decisión",
  "eval.benchmark": "Lanzó una evaluación comparativa",
  "eval.run": "Lanzó una evaluación",
  "evidence.raw_export": "Exportó originales",
  "index.rebuild": "Pidió reconstruir la búsqueda",
  "ingest.cancel": "Canceló el procesamiento de un documento",
  "ingest.retry": "Reintentó el procesamiento de un documento",
  "ingest.submit": "Añadió una fuente",
  "interop.export": "Exportó conocimiento",
  "knowledge.invalidate": "Invalidó conocimiento",
  "knowledge.propose": "Propuso un cambio en el conocimiento",
  "knowledge.verify": "Verificó conocimiento",
  "review.agent_decision_denied":
    "Se impidió que un agente decidiera una revisión",
  "review.agent_self_approval_denied":
    "Se impidió que un agente aprobara su propia propuesta",
  "review.person_self_approval_denied":
    "Se impidió que una persona aprobara su propia propuesta",
  "review.approval_recorded": "Registró una aprobación",
  "review.approve": "Aprobó una revisión",
  "review.comment.create": "Comentó una revisión",
  "review.publish": "Publicó una revisión",
  "review.publication_conflict": "Hubo un conflicto al publicar",
  "review.revise": "Modificó una propuesta en revisión",
  "review.rollback": "Deshizo una publicación",
  "review.submit": "Envió una propuesta a revisión",
  "schema.profile_activate": "Activó un perfil",
  "schema.profile_adopt": "Adoptó un perfil",
  "schema.profile_dry_run": "Ensayó un perfil sin aplicarlo",
  "schema.profile_rollback": "Volvió a un perfil anterior",
  "source.classification.decide": "Decidió los tipos de un documento",
  "source.retire": "Retiró una fuente",
  "source.screening.override": "Decidió sobre una fuente señalada",
  "source_connector.provider.register": "Registró un conector",
  "source_connector.register": "Registró un conector",
  "space.model_role.reset": "Volvió al modelo predeterminado",
  "space.model_role.update": "Cambió el modelo de una tarea",
  "team.credential.revoke": "Revocó una credencial",
  "team.vault_member.access": "Cambió el acceso de una persona",
  "team.vault_member.remove": "Quitó el acceso a una persona",
  "team_policy.reset": "Devolvió una política a su valor por defecto",
  "team_policy.update": "Cambió una política del equipo",
  "ticket_write_back.configure": "Cambió la escritura en tickets",
  "vault.register": "Registró una base",
  "vault.retrieval_settings.update": "Cambió la búsqueda de una base",
  "web_session.revoke": "Cerró una sesión de la consola",
  "workspace.bootstrap": "Preparó una sesión de trabajo",
  "workspace.claim.acquire": "Reservó un trabajo",
  "workspace.claim.handoff": "Traspasó un trabajo",
  "workspace.claim.heartbeat": "Mantuvo la reserva de un trabajo",
  "workspace.claim.release": "Liberó un trabajo",
  "workspace.context.update": "Actualizó el contexto de una sesión",
  "workspace.event.append": "Anotó algo en una sesión",
  "workspace.handoff.import": "Importó un traspaso",
  "workspace.participant.add": "Añadió un participante a una sesión",
  "workspace.promotion.request": "Pidió publicar trabajo de una sesión",
};

/** The action in words; one without wording is named by its code. */
export const auditAction = (code: string): string =>
  Object.hasOwn(AUDIT_ACTIONS, code) ? AUDIT_ACTIONS[code]! : `Acción ${code}`;

/** Kinds of resource worth filtering by. */
export const AUDIT_RESOURCES: Readonly<Record<string, string>> = {
  principal: "Agentes",
  api_token: "Tokens de API",
  vault_member: "Accesos de personas",
  team_governance_policy: "Políticas del equipo",
  review: "Revisiones",
  knowledge_document: "Conocimiento",
  source: "Fuentes",
  ingest_job: "Procesamiento",
  agent_session: "Sesiones de trabajo",
  assurance_finding: "Hallazgos de calidad",
  source_connector: "Conectores",
  vault: "Bases de conocimiento",
  web_session: "Sesiones de la consola",
};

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
