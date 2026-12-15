/**
 * BRIEF view of a session bootstrap: what an agent needs to resume work
 * (its open claims with their fences, the handoffs and findings left for it,
 * the decisions, blockers and gaps, and the cited context) without the
 * revision-set plumbing, the raw event log or the ranking traces. The FULL
 * response stays the default; BRIEF only leaves fields out.
 */
import { REQUIRED_FRONTMATTER_FIELDS } from "@akp/validation";

type Row = Record<string, unknown>;

const asRows = (value: unknown): Row[] =>
  Array.isArray(value)
    ? value.filter(
        (entry): entry is Row => !!entry && typeof entry === "object",
      )
    : [];
const asRow = (value: unknown): Row =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : {};

/** A workspace event as the agent acts on it: who, what kind, what it says. */
function briefEvent(event: Row): Row {
  return {
    id: String(event.id),
    type: event.event_type ?? event.eventType,
    ...(event.claim_id || event.claimId
      ? { claimId: event.claim_id ?? event.claimId }
      : {}),
    ...(event.actor_principal_id || event.actorPrincipalId
      ? { by: event.actor_principal_id ?? event.actorPrincipalId }
      : {}),
    payload: event.payload,
  };
}

/** A handoff's payload without the revision it was written against. */
function briefHandoff(event: Row): Row {
  const brief = briefEvent(event);
  const { contextRevision: _revision, ...payload } = asRow(brief.payload);
  return { ...brief, payload };
}

function briefClaim(claim: Row): Row {
  return {
    claimId: claim.id,
    workKey: claim.workKey,
    ...(claim.objectRefId ? { objectRefId: claim.objectRefId } : {}),
    ownerPrincipalId: claim.ownerPrincipalId,
    status: claim.status,
    fencingToken: claim.fencingToken,
    leaseExpiresAt: claim.leaseExpiresAt,
  };
}

function briefContextItem(item: Row): Row {
  const identity = asRow(item.identity);
  const document = asRow(identity.document);
  const heading = Array.isArray(identity.headingPath)
    ? identity.headingPath.filter(Boolean).join(" > ")
    : "";
  return {
    path: document.path,
    title: document.title ?? identity.title,
    ...(heading ? { section: heading } : {}),
    documentId: identity.documentId,
    ...(identity.unitId ? { unitId: identity.unitId } : {}),
    ...(item.trust ? { trust: item.trust } : {}),
    ...(item.lifecycle && item.lifecycle !== "ACTIVE"
      ? { lifecycle: item.lifecycle }
      : {}),
    content: item.content,
  };
}

const nonEmpty = (key: string, value: unknown): Row =>
  Array.isArray(value) && value.length === 0 ? {} : { [key]: value };

export function briefBootstrap(response: Row): Row {
  const authorization = asRow(response.authorization);
  const context = asRow(response.context);
  const identity = asRow(context.identity);
  const profile = asRow(response.knowledgeProfile);
  return {
    view: "BRIEF",
    revisionSetHash: response.revisionSetHash,
    principal: {
      id: authorization.principalId,
      kind: authorization.principalKind,
      allowedActions: authorization.allowedActions,
    },
    suggestedActions: response.suggestedActions,
    // What a promotion must satisfy, so an agent can write it right the
    // first time: the document kinds this vault's profile allows (the
    // frontmatter `type`), the frontmatter every document needs, and whether
    // a person must approve it.
    promotion: {
      allowedKinds: profile.allowedKnowledgeKinds,
      requiredFrontmatter: REQUIRED_FRONTMATTER_FIELDS,
      reviewRequired: asRow(profile.promotion).reviewRequired,
    },
    openWork: asRows(response.openWork).map(briefClaim),
    ...nonEmpty("handoffs", asRows(response.handoffs).map(briefHandoff)),
    ...nonEmpty("findings", asRows(response.findings).map(briefEvent)),
    ...nonEmpty("decisions", asRows(response.decisions).map(briefEvent)),
    ...nonEmpty("blockers", asRows(response.blockers).map(briefEvent)),
    ...nonEmpty("lifecycleGaps", response.lifecycleGaps ?? []),
    context: {
      status: identity.status,
      requiredActions: context.requiredActions,
      items: asRows(context.content).map(briefContextItem),
      ...nonEmpty("gaps", context.gaps ?? []),
      ...nonEmpty("conflicts", context.conflicts ?? []),
    },
  };
}
