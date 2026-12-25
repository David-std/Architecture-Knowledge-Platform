import { t } from "../../../lib/i18n";
import { quantity, sentenceList } from "../../../lib/work-labels";

export type SessionEvent = {
  id: string | number;
  event_type: string;
  payload?: unknown;
  session_version?: number;
  actor_principal_id?: string | null;
  created_at?: string;
};

export function sessionObjectGroups(events: SessionEvent[]) {
  return {
    captures: events.filter((event) =>
      ["FINDING", "ARTIFACT", "DECISION_CANDIDATE"].includes(event.event_type),
    ),
    handoffs: events.filter((event) => event.event_type === "CLAIM_HANDOFF"),
    blockers: events.filter((event) =>
      ["BLOCKER", "QUESTION"].includes(event.event_type),
    ),
  };
}

export function eventPayload(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** What the giver of a handoff wrote, for that work and at that moment. */
export interface HandoffView {
  id: string;
  createdAt: string | null;
  fromPrincipalId: string | null;
  toPrincipalId: string | null;
  toUserId: string | null;
  workKey: string | null;
  summary: string | null;
  completed: string[];
  remaining: string[];
  blockers: string[];
  questions: string[];
  /** Items of those lists that are not text and cannot be shown as such. */
  unreadable: number;
}

export interface SessionPending {
  /** Newest first. */
  handoffs: HandoffView[];
  /** Questions and blockers registered on their own, newest first. */
  recorded: SessionEvent[];
  /** Written only when someone updates the whole session's work context. */
  followUps: string[];
  /** The newest handoff that left something open, to point to. */
  openHandoff: HandoffView | null;
}

const textOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

function textItems(value: unknown): { items: string[]; unreadable: number } {
  if (value === undefined || value === null)
    return { items: [], unreadable: 0 };
  const list = Array.isArray(value) ? value : [value];
  const items = list.flatMap((item) => textOrNull(item) ?? []);
  const blank = list.filter(
    (item) => typeof item === "string" && !item.trim(),
  ).length;
  return { items, unreadable: list.length - items.length - blank };
}

const newestFirst = (left: SessionEvent, right: SessionEvent) =>
  (right.session_version ?? Number(right.id)) -
  (left.session_version ?? Number(left.id));

function handoffView(event: SessionEvent): HandoffView {
  const payload = eventPayload(event.payload);
  const completed = textItems(payload.completed);
  const remaining = textItems(payload.remaining);
  const blockers = textItems(payload.blockers);
  const questions = textItems(payload.questions);
  return {
    id: String(event.id),
    createdAt: event.created_at ?? null,
    fromPrincipalId:
      event.actor_principal_id ?? textOrNull(payload.fromPrincipalId),
    toPrincipalId: textOrNull(payload.toPrincipalId),
    toUserId: textOrNull(payload.toUserId),
    workKey: textOrNull(payload.workKey),
    summary: textOrNull(payload.summary),
    completed: completed.items,
    remaining: remaining.items,
    blockers: blockers.items,
    questions: questions.items,
    unreadable:
      completed.unreadable +
      remaining.unreadable +
      blockers.unreadable +
      questions.unreadable,
  };
}

const leavesOpen = (handoff: HandoffView) =>
  handoff.remaining.length +
    handoff.blockers.length +
    handoff.questions.length >
  0;

/**
 * Three scopes that say different things and never share an item: what each
 * handoff left, what was registered on its own, and the session's own list.
 * None of them records whether something was answered or done.
 */
export function sessionPending(
  events: readonly SessionEvent[],
  followUps: unknown,
): SessionPending {
  const sorted = [...events].sort(newestFirst);
  const groups = sessionObjectGroups(sorted);
  const handoffs = groups.handoffs.map(handoffView);
  return {
    handoffs,
    recorded: groups.blockers,
    followUps: textItems(followUps).items,
    openHandoff: handoffs.find(leavesOpen) ?? null,
  };
}

/** "1 pregunta y 2 pendientes": what a handoff left open, counted. */
export function handoffOpenText(handoff: HandoffView): string {
  return sentenceList(
    [
      handoff.questions.length
        ? quantity(handoff.questions.length, t("pregunta"), t("preguntas"))
        : "",
      handoff.remaining.length
        ? quantity(handoff.remaining.length, t("pendiente"), "pendientes")
        : "",
      handoff.blockers.length
        ? quantity(handoff.blockers.length, t("bloqueo"), t("bloqueos"))
        : "",
    ].filter(Boolean),
  );
}

/**
 * What to say beside an empty scope: null when no handoff left anything, so
 * that an empty list is never read as "all settled" next to one that did.
 */
export function openHandoffText(pending: SessionPending): string | null {
  const open = pending.openHandoff;
  if (!open) return null;
  const which =
    open.id === pending.handoffs[0]?.id
      ? t("El último traspaso")
      : t("Un traspaso anterior");
  return t`${which} deja ${handoffOpenText(open)}, y AKP no registra si se resolvió.`;
}
