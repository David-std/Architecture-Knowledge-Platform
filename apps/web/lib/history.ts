import { localized, t } from "./i18n";

export interface HistoryAuthor {
  kind: "PERSON" | "AGENT";
  name: string;
  person: string;
}
export interface HistoryEntrySummary {
  id: string;
  vaultId: string;
  title: string;
  visibility: "ME" | "TEAM";
  writtenBy: HistoryAuthor;
  mine: boolean;
  decisions: number;
  conversationId: string | null;
  happenedAt: string;
  excerpt?: string;
}
export interface HistoryDecision {
  decision: string;
  why: string;
  decidedBy: "PERSON" | "AGENT";
  leftAside: Array<{ option: string; why: string }>;
}
export interface HistoryProposal {
  reviewId: string;
  decision: number;
  kind: "decision" | "policy";
  status: string;
  /** What whoever decided it said. */
  reason?: string | null;
}
export interface HistoryEntry extends HistoryEntrySummary {
  corrections: number;
  consulted: Array<{
    question: string;
    kind: "SEARCH" | "ANSWER";
    found: Array<{ documentId: string; title: string; confirmed: boolean }>;
  }>;
  proposals: HistoryProposal[];
  content: {
    asked?: string;
    done: string;
    results?: string;
    decisions: HistoryDecision[];
    pending?: string;
    references: Array<{ kind: string; value: string }>;
  };
}
export interface HistoryConversationSummary {
  id: string;
  vaultId: string;
  title: string;
  visibility: "ME" | "TEAM";
  writtenBy: HistoryAuthor;
  mine: boolean;
  messageCount: number;
  updatedAt: string;
}
export interface HistoryConversation extends HistoryConversationSummary {
  messages: Array<{ by: "PERSON" | "AGENT"; at: string | null; text: string }>;
}

/** What contradicts it has to be settled first, so it is not offered. */
export type Verdict = "AGREES" | "AMENDS" | "REPLACES" | "UNRELATED";
export const VERDICTS = (): Readonly<Record<Verdict, string>> => ({
  AGREES: t("Dice lo mismo"),
  AMENDS: t("Cambia una parte"),
  REPLACES: t("Lo reemplaza"),
  UNRELATED: t("No tiene que ver"),
});

export const HISTORY_ERRORS: Readonly<Record<string, string>> = localized(
  () => ({
    HISTORY_NOT_COMPARED: t(
      "Mientras tanto se aprobó algo más que habla de lo mismo. Compáralo también.",
    ),
    HISTORY_TEAM_NEEDS_PROPOSE: t(
      "En el historial del equipo escribe quien puede proponer cambios. Guárdalo solo para ti, o pide el rol Colaboración a quien administra.",
    ),
    HISTORY_HAS_CREDENTIALS: t(
      "Parece que hay una clave o una contraseña en el texto. Quítala: el historial no guarda ninguna.",
    ),
    HISTORY_BEHIND_A_DECISION: t(
      "El equipo aprobó una decisión de esta entrada: sigue a la vista para que se sepa de dónde salió.",
    ),
    HISTORY_NOT_SHARED: t(
      "Solo la ves tú. Compártela con tu equipo antes de proponerla.",
    ),
    HISTORY_ALREADY_PROPOSED: t("Esta decisión ya está propuesta."),
    HISTORY_DECISION_NOT_APPROVED: t(
      "Primero hay que aprobarla como decisión.",
    ),
    HISTORY_COMPARISON_UNAVAILABLE: t(
      "No se pudo comparar con lo aprobado. Prueba otra vez.",
    ),
    KNOWLEDGE_PROFILE_KIND_NOT_ALLOWED: t(
      "Esta base no admite ese tipo de documento.",
    ),
    SEVERAL_CONVERSATIONS: t(
      "Ese archivo trae varias conversaciones. Exporta solo la que quieres guardar.",
    ),
    HISTORY_DECISION_PROPOSED: t(
      "Una de esas decisiones ya se propuso o se aprobó: deja su texto como estaba y escribe el cambio como otra decisión.",
    ),
    NOT_A_CONVERSATION: t("Ese archivo no tiene una conversación."),
    CONVERSATION_TOO_LONG: t("La conversación es demasiado larga."),
  }),
);

/** A title without the marks of code that an assistant may put in it. */
export const plainTitle = (title: string): string => title.replaceAll("`", "");

/** The proposal in force of a decision, as a decision or as a policy. */
export const proposalOf = (
  entry: Pick<HistoryEntry, "proposals">,
  decision: number,
  kind: HistoryProposal["kind"],
): HistoryProposal | undefined =>
  entry.proposals.filter(
    (one) =>
      one.decision === decision &&
      one.kind === kind &&
      !["REJECTED", "ROLLED_BACK"].includes(one.status),
  )[0];
