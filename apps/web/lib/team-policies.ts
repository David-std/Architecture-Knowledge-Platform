/**
 * Spanish wording and form parsing for the team policies page. The API owns
 * the catalog (actions, defaults, supported decisions) and validates every
 * change; this module only names what the page shows.
 */

export type Decision = "ALLOW" | "REQUIRE_APPROVAL" | "DENY";

export interface GovernedActionView {
  action: string;
  group: "TICKET_WRITE_BACK" | "REVIEW" | "CREDENTIALS";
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
    action: string;
    decision: Decision;
  }>;
  agents: Array<{ id: string; displayName: string }>;
  fixedRules: Array<{ code: string; description: string }>;
}

export const DECISION_LABELS: Record<Decision, string> = {
  ALLOW: "Permitir",
  REQUIRE_APPROVAL: "Requiere aprobación",
  DENY: "Denegar",
};

export const GROUP_LABELS: Record<GovernedActionView["group"], string> = {
  TICKET_WRITE_BACK: "Tickets y pull requests",
  REVIEW: "Revisiones",
  CREDENTIALS: "Credenciales (todo el espacio)",
};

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
> = {
  COMMENT: {
    label: "Comentar un traspaso",
    description: "Publica en el ticket el resumen de un traspaso de trabajo.",
    risk: "el comentario se publica sin que nadie lo lea antes.",
  },
  TRANSITION: {
    label: "Pasar a en curso",
    description:
      "Mueve el ticket reservado a «en curso»; en GitHub solo le pone una etiqueta.",
    risk: "una reserva cambia el estado del ticket sin revisión.",
  },
  CLOSE: {
    label: "Cerrar el ticket al completar",
    description:
      "Cierra el ticket cuando el trabajo termina con evidencia. En un pull request de GitHub solo cambia la etiqueta.",
    risk: "el ticket se cierra sin que una persona confirme que está hecho.",
  },
  CREATE_ISSUE: {
    label: "Crear tickets",
    description:
      "Abre tickets o incidencias en los proyectos, equipos o repositorios configurados.",
    risk: "un agente desorientado puede llenar el tablero.",
  },
  REQUEST_REVIEWERS: {
    label: "Pedir revisores en un pull request",
    description: "Solicita la revisión de personas concretas.",
    risk: "los agentes notifican a personas directamente.",
  },
  MERGE_PULL_REQUEST: {
    label: "Fusionar un pull request",
    description:
      "Fusiona solo si GitHub confirma las comprobaciones y revisiones que exige; nunca lo fuerza.",
    risk: "el código llega a la rama destino a petición de un agente. Protege la rama en GitHub.",
  },
  CLOSE_PULL_REQUEST: {
    label: "Cerrar un pull request sin fusionar",
    description: "Cierra el pull request; la rama no se toca.",
    risk: "los agentes descartan pull requests abiertos.",
  },
  REVIEW_DECISION: {
    label: "Aprobar o rechazar revisiones de conocimiento",
    description:
      "Permite decidir a los agentes. Sin esta política solo deciden personas. El agente necesita además la acción «Decidir revisiones».",
    risk: "lo que un agente aprueba pasa a ser conocimiento aprobado.",
  },
  REVIEW_SELF_APPROVAL: {
    label: "Un agente aprueba propuestas de su propio lado",
    description:
      "Permite que un agente apruebe una propuesta escrita por él, por su dueño o por otro agente del mismo dueño. Necesita además la política anterior. Rechazarlas siempre se puede, y una persona y sus agentes cuentan como una sola aprobación. Lo que puede hacer una persona con lo suyo lo decide la política siguiente.",
    risk: "ADVERTENCIA: nadie más revisa lo que el agente escribe. Si basta una aprobación, sus propias propuestas pasan a ser conocimiento aprobado.",
  },
  REVIEW_PERSON_SELF_APPROVAL: {
    label: "Una persona aprueba sus propias propuestas",
    description:
      "Permite que una persona apruebe una propuesta escrita por ella misma o por uno de sus agentes. Si la deniegas, tiene que aprobarla otra persona (o el agente de otra persona, si los agentes pueden decidir), y sus agentes tampoco pueden aprobarla por ella aunque la política anterior lo permita: gana la regla más estricta. Rechazar y solicitar cambios siempre se puede.",
    risk: "",
    denyWarning:
      "si esta base tiene una sola persona que revisa, nadie podrá aprobar sus propuestas. Comprueba antes que haya al menos otra persona con permiso de revisión.",
  },
  PERSON_TOKEN_GOVERNANCE: {
    label: "Gobernar con el token de API de una persona",
    description:
      "Permite que la línea de comandos, los programas y las herramientas conectadas por MCP decidan revisiones, añadan fuentes y actualicen la búsqueda con el token de una persona. Solo vale si todos los espacios del token lo permiten.",
    risk: "ADVERTENCIA: cualquier cliente con ese token actúa con toda la autoridad de la persona, y una instrucción plantada en un documento puede dirigirlo. Es preferible dar a cada agente su propia identidad.",
  },
};

/** Why an approval was refused and what to do, for the review page. */
export const APPROVAL_REFUSALS: Record<string, { why: string; next: string }> =
  {
    REVIEW_PERSON_SELF_APPROVAL_DENIED: {
      why: "Esta propuesta la escribiste tú o uno de tus agentes, y la política de esta base no permite que una persona apruebe sus propias propuestas. Este intento no ha registrado ninguna aprobación.",
      next: "Pide a otra persona con permiso de revisión que la apruebe. Tus agentes tampoco pueden aprobarla. Si no hay nadie más que revise, una persona administradora puede permitir «Una persona aprueba sus propias propuestas» en Políticas del equipo. Mientras tanto puedes rechazarla o solicitar cambios.",
    },
  };

export const FIXED_RULE_INFO: Record<
  string,
  { label: string; description: string }
> = {
  NO_ACTION_FROM_UNTRUSTED_TEXT: {
    label: "Ninguna acción sale del texto de un ticket o documento",
    description:
      "AKP solo escribe a partir de sus propios registros de coordinación o de una petición con formato fijo de una identidad autenticada.",
  },
  EVERY_ACTION_AUDITED: {
    label: "Todo queda auditado",
    description:
      "Cada cambio de política, petición, decisión y escritura queda registrado.",
  },
  SEPARATE_READ_WRITE_CREDENTIALS: {
    label: "Credenciales de lectura y escritura separadas",
    description:
      "La escritura usa su propia referencia de credencial; el secreto nunca se guarda.",
  },
  AUTHORIZATION_SCOPE: {
    label: "El alcance de permisos siempre se comprueba",
    description:
      "Una política concede una acción, nunca acceso a un espacio, una base o una carpeta que la identidad no tenga. AKP no sube código, commits ni ramas.",
  },
};

const POLICY_RESULTS: Record<string, string> = {
  SAVED: "Política guardada. Se aplica desde la siguiente petición.",
  RESET: "Regla quitada. Se aplica la regla de la base o el valor por defecto.",
  TEAM_POLICY_RISK_ACKNOWLEDGEMENT_REQUIRED:
    "No se ha cambiado nada: marca «Entiendo el riesgo de permitirlo» para poder permitirlo.",
  INVALID_TEAM_POLICY: "No se ha cambiado nada: esa combinación no es válida.",
  SPACE_ACCESS_DENIED:
    "No se ha cambiado nada: hace falta administrar todo el espacio.",
  VAULT_ACCESS_DENIED:
    "No se ha cambiado nada: hace falta administrar toda la base.",
};

/** The outcome of saving a policy; an unknown code is kept in the text. */
export function policyResult(code: string): { ok: boolean; text: string } {
  return {
    ok: code === "SAVED" || code === "RESET",
    text: Object.hasOwn(POLICY_RESULTS, code)
      ? POLICY_RESULTS[code]!
      : `No se pudo completar (${code}).`,
  };
}

const PROVIDER_NAMES: Record<string, string> = {
  jira: "Jira",
  linear: "Linear",
  github: "GitHub",
};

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
