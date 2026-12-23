import { localized, t } from "../../../lib/i18n";
export type WorkActivity = {
  id: string;
  objectRefId: string;
  targetRefId: string | null;
  action: string;
  derivation: string;
};

export function relationDirection(
  event: WorkActivity,
  focusObjectId: string,
): "OUTGOING" | "INCOMING" | "SELF" | "NONE" {
  if (
    event.objectRefId === focusObjectId &&
    event.targetRefId === focusObjectId
  ) {
    return "SELF";
  }
  if (event.objectRefId === focusObjectId && event.targetRefId) {
    return "OUTGOING";
  }
  if (event.targetRefId === focusObjectId) {
    return "INCOMING";
  }
  return "NONE";
}

const RELATION_DIRECTION_LABELS: Record<
  ReturnType<typeof relationDirection>,
  string
> = localized(() => ({
  OUTGOING: t("Desde este elemento"),
  INCOMING: t("Hacia este elemento"),
  SELF: t("Sobre sí mismo"),
  NONE: "—",
}));

export function relationDirectionLabel(
  direction: ReturnType<typeof relationDirection>,
): string {
  return RELATION_DIRECTION_LABELS[direction];
}

export function relatedObjectId(
  event: WorkActivity,
  focusObjectId: string,
): string | null {
  const direction = relationDirection(event, focusObjectId);
  if (direction === "OUTGOING") return event.targetRefId;
  if (direction === "INCOMING") return event.objectRefId;
  if (direction === "SELF") return focusObjectId;
  return null;
}

/**
 * The event that says this element itself ended. "A resolved B" ends B, not A,
 * and a later reopening cancels an earlier end.
 */
export function endingEvent<T extends WorkActivity & { occurredAt: string }>(
  events: readonly T[],
  focusObjectId: string,
): T | null {
  const own = events
    .filter((event) =>
      event.action === "RESOLVED"
        ? event.targetRefId === focusObjectId
        : ["CLOSED", "REOPENED"].includes(event.action) &&
          event.objectRefId === focusObjectId,
    )
    .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt));
  return own[0] && own[0].action !== "REOPENED" ? own[0] : null;
}

const RELATION_VERBS: Readonly<Record<string, string>> = localized(() => ({
  LINKED: t("está vinculado con"),
  REFERENCED: t("menciona"),
  CAUSED: t("causó"),
  RESOLVED: t("resolvió"),
  DEPENDS_ON: t("depende de"),
}));

/** A recorded relation as a sentence, or null when no plain verb fits it. */
export function relationSentence(
  event: WorkActivity & { relationKind: string | null },
  focusObjectId: string,
  otherName: string,
): string | null {
  const code = event.relationKind ?? event.action;
  if (!Object.hasOwn(RELATION_VERBS, code)) return null;
  const verb = RELATION_VERBS[code]!;
  const direction = relationDirection(event, focusObjectId);
  if (direction === "OUTGOING") return t`Este elemento ${verb} «${otherName}».`;
  if (direction === "INCOMING") return t`«${otherName}» ${verb} este elemento.`;
  return null;
}

export type DependencyPerspective = "DECLARED" | "STATIC" | "OBSERVED";

export interface DependencyPerspectiveRow {
  relatedId: string;
  declared: boolean;
  static: boolean;
  observed: boolean;
  status: "ALIGNED" | "PERSPECTIVE_GAP";
}

export function dependencyPerspective(
  derivation: string,
): DependencyPerspective | null {
  if (derivation === "SOURCE_EXPLICIT" || derivation === "HUMAN_ASSERTED") {
    return "DECLARED";
  }
  if (derivation === "STATICALLY_RESOLVED") return "STATIC";
  if (
    derivation === "RUNTIME_OBSERVED" ||
    derivation === "DYNAMICALLY_PROVEN"
  ) {
    return "OBSERVED";
  }
  return null;
}

export function compareDependencyPerspectives(
  dependencies: Array<{ relatedId: string; derivation: string }>,
): DependencyPerspectiveRow[] {
  const grouped = new Map<string, Set<DependencyPerspective>>();
  for (const dependency of dependencies) {
    const perspective = dependencyPerspective(dependency.derivation);
    if (!perspective) continue;
    const current = grouped.get(dependency.relatedId) ?? new Set();
    current.add(perspective);
    grouped.set(dependency.relatedId, current);
  }

  return [...grouped.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([relatedId, perspectives]) => {
      const declared = perspectives.has("DECLARED");
      const staticDependency = perspectives.has("STATIC");
      const observed = perspectives.has("OBSERVED");
      return {
        relatedId,
        declared,
        static: staticDependency,
        observed,
        status:
          declared && staticDependency && observed
            ? ("ALIGNED" as const)
            : ("PERSPECTIVE_GAP" as const),
      };
    });
}

export function perspectiveStatusLabel(
  status: DependencyPerspectiveRow["status"],
): string {
  return status === "ALIGNED"
    ? t("Las vistas coinciden")
    : t("Las vistas no coinciden");
}

export type ExternalRefVerificationStatus =
  "PROVIDER_VERIFIED" | "RELAYED_UNVERIFIED" | "UNKNOWN";

export interface ExternalRefVerification {
  status: ExternalRefVerificationStatus;
  label: string;
  providerHealth: string | null;
  lifecycle: string | null;
}

function metadataRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function externalRefVerification(input: {
  authority: string;
  metadata: Record<string, unknown>;
}): ExternalRefVerification {
  const provenance = metadataRecord(input.metadata._akpProvenance);
  const source =
    typeof provenance.observationSource === "string"
      ? provenance.observationSource
      : null;
  const verified = provenance.providerVerified === true;
  const explicitlyUnverified = provenance.providerVerified === false;
  const providerHealth =
    typeof provenance.providerHealth === "string"
      ? provenance.providerHealth
      : null;
  const lifecycle =
    typeof provenance.lifecycle === "string" ? provenance.lifecycle : null;

  if (
    verified &&
    source === "AUTHENTICATED_PROVIDER_ADAPTER" &&
    input.authority === "MIRRORED_PROJECTION"
  ) {
    return {
      status: "PROVIDER_VERIFIED",
      label: t("Verificado directamente con la herramienta de origen"),
      providerHealth,
      lifecycle,
    };
  }
  if (explicitlyUnverified && source === "RELAYED_CLIENT") {
    return {
      status: "RELAYED_UNVERIFIED",
      label: t(
        "Enviado por un cliente, sin verificar con la herramienta de origen",
      ),
      providerHealth,
      lifecycle,
    };
  }
  return {
    status: "UNKNOWN",
    label: t("No consta verificación con la herramienta de origen"),
    providerHealth,
    lifecycle,
  };
}
