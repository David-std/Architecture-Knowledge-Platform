import { localized, t } from "./i18n";
/**
 * Spanish wording and form parsing for the team policies page. The API owns
 * the catalog (actions, defaults, supported decisions) and validates every
 * change; this module only names what the page shows.
 */

export type Decision = "ALLOW" | "REQUIRE_APPROVAL" | "DENY";

export interface GovernedActionView {
  action: string;
  group: "TICKET_WRITE_BACK" | "REVIEW" | "CREDENTIALS" | "SOURCES";
  scope: "VAULT" | "SPACE";
  perAgent: boolean;
  decisions: Decision[];
  defaultDecision: Decision;
  currentDecision: Decision | null;
  effectiveDecision: Decision;
  providers?: string[];
}

export interface TeamPoliciesView {
  spaceId: string;
  actions: GovernedActionView[];
  agentRules: Array<{
    agentPrincipalId: string;
    agentName: string | null;
    agentActive: boolean;
    action: string;
    decision: Decision;
  }>;
  agents: Array<{ id: string; displayName: string }>;
}

export const DECISION_LABELS: Record<Decision, string> = localized(() => ({
  ALLOW: t("Permitir"),
  REQUIRE_APPROVAL: t("Requiere aprobación"),
  DENY: t("Denegar"),
}));

export const GROUP_LABELS: Record<GovernedActionView["group"], string> =
  localized(() => ({
    SOURCES: t("Fuentes"),
    TICKET_WRITE_BACK: t("Tickets y pull requests"),
    REVIEW: t("Revisiones"),
    CREDENTIALS: t("Credenciales (todo el espacio)"),
  }));

export const ACTION_INFO: Record<
  string,
  {
    label: string;
    description: string;
    /** What allowing it exposes; empty when the default already allows it. */
    risk: string;
    /** What to check before denying an action that is allowed by default. */
    denyWarning?: string;
  }
> = localized(() => ({
  COMMENT: {
    label: t("Comentar un traspaso"),
    description: t(
      "Publica en el ticket el resumen de un traspaso de trabajo.",
    ),
    risk: t("el comentario se publica sin que nadie lo lea antes."),
  },
  TRANSITION: {
    label: t("Pasar a en curso"),
    description: t(
      "Mueve el ticket reservado a «en curso»; en GitHub solo le pone una etiqueta.",
    ),
    risk: t("una reserva cambia el estado del ticket sin revisión."),
  },
  CLOSE: {
    label: t("Cerrar el ticket al completar"),
    description: t(
      "Cierra el ticket cuando el trabajo termina con evidencia. En un pull request de GitHub solo cambia la etiqueta.",
    ),
    risk: t("el ticket se cierra sin que una persona confirme que está hecho."),
  },
  CREATE_ISSUE: {
    label: t("Crear tickets"),
    description: t(
      "Abre tickets o incidencias en los proyectos, equipos o repositorios configurados.",
    ),
    risk: t("un agente desorientado puede llenar el tablero."),
  },
  REQUEST_REVIEWERS: {
    label: t("Pedir revisores en un pull request"),
    description: t("Solicita la revisión de personas concretas."),
    risk: t("los agentes notifican a personas directamente."),
  },
  MERGE_PULL_REQUEST: {
    label: t("Fusionar un pull request"),
    description: t(
      "Fusiona solo si GitHub confirma las comprobaciones y revisiones que exige; nunca lo fuerza.",
    ),
    risk: t(
      "el código llega a la rama destino a petición de un agente. Protege la rama en GitHub.",
    ),
  },
  CLOSE_PULL_REQUEST: {
    label: t("Cerrar un pull request sin fusionar"),
    description: t("Cierra el pull request; la rama no se toca."),
    risk: t("los agentes descartan pull requests abiertos."),
  },
  REVIEW_DECISION: {
    label: t("Aprobar o rechazar revisiones de conocimiento"),
    description: t(
      "Permite decidir a los agentes. Sin esta política solo deciden personas. El agente necesita además la acción «Decidir revisiones».",
    ),
    risk: t("lo que un agente aprueba pasa a ser conocimiento aprobado."),
  },
  REVIEW_SELF_APPROVAL: {
    label: t("Un agente aprueba propuestas de su propio lado"),
    description: t(
      "Permite que un agente apruebe una propuesta escrita por él, por su dueño o por otro agente del mismo dueño. Necesita además la política anterior. Rechazarlas siempre se puede, y una persona y sus agentes cuentan como una sola aprobación. Lo que puede hacer una persona con lo suyo lo decide la política siguiente.",
    ),
    risk: t(
      "ADVERTENCIA: nadie más revisa lo que el agente escribe. Si basta una aprobación, sus propias propuestas pasan a ser conocimiento aprobado.",
    ),
  },
  REVIEW_PERSON_SELF_APPROVAL: {
    label: t("Una persona aprueba sus propias propuestas"),
    description: t(
      "Permite que una persona apruebe una propuesta escrita por ella misma o por uno de sus agentes. Si la deniegas, tiene que aprobarla otra persona (o el agente de otra persona, si los agentes pueden decidir), y sus agentes tampoco pueden aprobarla por ella aunque la política anterior lo permita: gana la regla más estricta. Rechazar y solicitar cambios siempre se puede.",
    ),
    risk: "",
    denyWarning: t(
      "si esta base tiene una sola persona que revisa, nadie podrá aprobar sus propuestas. Comprueba antes que haya al menos otra persona con permiso de revisión.",
    ),
  },
  AGENT_SOURCE_SUBMISSION: {
    label: t("Los agentes añaden fuentes"),
    description: t(
      "Permite que un agente suba archivos. Cada uno se lee, se comprueba y queda como propuesta que revisa una persona.",
    ),
    risk: "",
  },
  PERSON_TOKEN_GOVERNANCE: {
    label: t("Gobernar con el token de API de una persona"),
    description: t(
      "Permite que la línea de comandos, los programas y las herramientas conectadas por MCP decidan revisiones, añadan fuentes y actualicen la búsqueda con el token de una persona. Solo vale si todos los espacios del token lo permiten.",
    ),
    risk: t(
      "ADVERTENCIA: cualquier cliente con ese token actúa con toda la autoridad de la persona, y una instrucción plantada en un documento puede dirigirlo. Es preferible dar a cada agente su propia identidad.",
    ),
  },
}));

/** Why an approval was refused and what to do, for the review page. */
export const APPROVAL_REFUSALS: Record<string, { why: string; next: string }> =
  localized(() => ({
    REVIEW_PERSON_SELF_APPROVAL_DENIED: {
      why: t(
        "Esta propuesta la escribiste tú o uno de tus agentes, y la política de esta base no permite que una persona apruebe sus propias propuestas. Este intento no ha registrado ninguna aprobación.",
      ),
      next: t(
        "Pide a otra persona con permiso de revisión que la apruebe. Tus agentes tampoco pueden aprobarla. Si no hay nadie más que revise, una persona administradora puede permitir «Una persona aprueba sus propias propuestas» en Políticas del equipo. Mientras tanto puedes rechazarla o solicitar cambios.",
      ),
    },
    REVIEW_PROFILE_STALE: {
      why: t(
        "Las reglas de esta base cambiaron después de que se enviara esta propuesta. No se ha publicado, ni cuenta esta aprobación.",
      ),
      next: t(
        "Solicita cambios: quien la propuso la vuelve a enviar, aunque sea con el mismo texto, y se revisa con las reglas de ahora.",
      ),
    },
    DOCUMENT_ID_TAKEN: {
      why: t(
        "Otro documento de esta base ya tiene el mismo id, y dos no pueden compartirlo. La propuesta no se ha publicado.",
      ),
      next: t(
        "Solicita cambios para que lleve un id que no se use, o recházala y propón el cambio sobre el documento que ya existe.",
      ),
    },
    DOCUMENT_ID_CHANGED: {
      why: t(
        "Esta propuesta cambia el id de un documento que ya existe, y las referencias a él se perderían. No se ha publicado.",
      ),
      next: t("Solicita cambios para que conserve el id que tenía."),
    },
    PUBLICATION_CONFLICT: {
      why: t(
        "Otra propuesta publicó cambios en los mismos documentos después de escribirse esta. No se ha publicado, y ha vuelto a quien la propuso.",
      ),
      next: t(
        "Quien la propuso tiene que rehacerla sobre la versión actual. También puedes rechazarla.",
      ),
    },
    PUBLICATION_LOCKED: {
      why: t(
        "En este momento se está publicando esta propuesta u otra, y se publican de una en una. Si la aprobaste, tu aprobación ya cuenta.",
      ),
      next: t("Vuelve a intentarlo dentro de un momento."),
    },
    SOURCE_REVISION_SUPERSEDED: {
      why: t(
        "El archivo del que salió esta propuesta tiene una versión más nueva. No se ha publicado.",
      ),
      next: t("Recházala y revisa la propuesta de la versión nueva."),
    },
    REVIEW_ALREADY_DECIDED: {
      why: t("Otra persona decidió esta propuesta antes que tú."),
      next: t("Aquí ves cómo quedó."),
    },
  }));

/** Why a publication could not be undone and what to do, for the review page. */
export const ROLLBACK_REFUSALS: Record<string, { why: string; next: string }> =
  localized(() => ({
    ROLLBACK_CONFLICT: {
      why: t(
        "Una publicación posterior cambió los mismos documentos, y deshacer esta quitaría parte de aquella. No ha cambiado nada.",
      ),
      next: t(
        "Deshaz antes la publicación posterior, o propón un cambio que deje el documento como debe quedar.",
      ),
    },
    PUBLICATION_LOCKED: {
      why: t(
        "En este momento se está publicando otra propuesta, y se publican de una en una. No ha cambiado nada.",
      ),
      next: t("Vuelve a intentarlo dentro de un momento."),
    },
  }));

const POLICY_RESULTS: Record<string, string> = localized(() => ({
  SAVED: t("Política guardada. Se aplica desde la siguiente petición."),
  RESET: t(
    "Regla quitada. Se aplica la regla de la base o el valor por defecto.",
  ),
  TEAM_POLICY_RISK_ACKNOWLEDGEMENT_REQUIRED: t(
    "No se ha cambiado nada: marca «Entiendo el riesgo de permitirlo» para poder permitirlo.",
  ),
  INVALID_TEAM_POLICY: t(
    "No se ha cambiado nada: esa combinación no es válida.",
  ),
  SPACE_ACCESS_DENIED: t(
    "No se ha cambiado nada: hace falta administrar todo el espacio.",
  ),
  VAULT_ACCESS_DENIED: t(
    "No se ha cambiado nada: hace falta administrar toda la base.",
  ),
}));

/** The outcome of saving a policy; an unknown code is kept in the text. */
export function policyResult(code: string): { ok: boolean; text: string } {
  return {
    ok: code === "SAVED" || code === "RESET",
    text: Object.hasOwn(POLICY_RESULTS, code)
      ? POLICY_RESULTS[code]!
      : t`No se pudo completar (${code}).`,
  };
}

const PROVIDER_NAMES: Record<string, string> = localized(() => ({
  jira: t("Jira"),
  linear: t("Linear"),
  github: "GitHub",
}));

export function providersLabel(providers: string[] | undefined): string {
  return (providers ?? [])
    .map((provider) => PROVIDER_NAMES[provider] ?? provider)
    .join(", ");
}

const UUID = /^[0-9a-f-]{36}$/iu;

/** The rule a form targets; a space action names no vault and no agent. */
export function teamPolicyFromForm(form: FormData): {
  spaceId: string;
  vaultId: string | null;
  agentPrincipalId: string | null;
  action: string;
} {
  const value = (name: string) => String(form.get(name) ?? "").trim();
  const vault = value("scope") !== "SPACE";
  const agent = vault ? value("agentPrincipalId") : "";
  const rule = {
    spaceId: value("spaceId"),
    vaultId: vault ? value("vaultId") : null,
    agentPrincipalId: agent || null,
    action: value("action"),
  };
  if (
    !UUID.test(rule.spaceId) ||
    (rule.vaultId !== null && !UUID.test(rule.vaultId)) ||
    (rule.agentPrincipalId !== null && !UUID.test(rule.agentPrincipalId)) ||
    !/^[A-Z_]{1,40}$/u.test(rule.action)
  )
    throw new Error("TEAM_POLICY_TARGET_INVALID");
  return rule;
}

/** As `PUBLICATION_CONFLICT_REASON` of the contracts, which the API writes. */
const PUBLICATION_CONFLICT_REASON =
  "Canonical knowledge changed the same files after this draft; revise it against the current revision.";

/** What was said when a proposal came back, by a person or by AKP. */
export const decisionReason = (
  reason: string | null | undefined,
): string | null =>
  reason === PUBLICATION_CONFLICT_REASON
    ? t(
        "Otra propuesta cambió los mismos documentos después de escribirse esta. Revísala sobre lo que hay ahora.",
      )
    : (reason ?? null);
