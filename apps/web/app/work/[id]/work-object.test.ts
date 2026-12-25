import { describe, expect, it } from "vitest";
import {
  compareDependencyPerspectives,
  endingEvent,
  externalRefVerification,
  perspectiveStatusLabel,
  relatedObjectId,
  relationDirection,
  relationDirectionLabel,
  relationSentence,
} from "./work-object";

describe("work object relations", () => {
  it("keeps explicit relation direction around the focused work object", () => {
    const outgoing = {
      id: "1",
      objectRefId: "ticket",
      targetRefId: "deployment",
      action: "LINKED",
      derivation: "SOURCE_EXPLICIT",
    };
    const incoming = {
      id: "2",
      objectRefId: "deployment",
      targetRefId: "ticket",
      action: "RESOLVED",
      derivation: "HUMAN_ASSERTED",
    };

    expect(relationDirection(outgoing, "ticket")).toBe("OUTGOING");
    expect(relatedObjectId(outgoing, "ticket")).toBe("deployment");
    expect(relationDirection(incoming, "ticket")).toBe("INCOMING");
    expect(relatedObjectId(incoming, "ticket")).toBe("deployment");
    expect(relationDirectionLabel(relationDirection(outgoing, "ticket"))).toBe(
      "Desde este elemento",
    );
    expect(relationDirectionLabel(relationDirection(incoming, "ticket"))).toBe(
      "Hacia este elemento",
    );
  });

  it("keeps declared, static and observed dependency perspectives distinct", () => {
    const comparison = compareDependencyPerspectives([
      { relatedId: "db", derivation: "SOURCE_EXPLICIT" },
      { relatedId: "db", derivation: "STATICALLY_RESOLVED" },
      { relatedId: "db", derivation: "RUNTIME_OBSERVED" },
      { relatedId: "queue", derivation: "SOURCE_EXPLICIT" },
      { relatedId: "queue", derivation: "DYNAMICALLY_PROVEN" },
      { relatedId: "ignored", derivation: "MODEL_INFERRED" },
    ]);

    expect(comparison).toEqual([
      {
        relatedId: "db",
        declared: true,
        static: true,
        observed: true,
        status: "ALIGNED",
      },
      {
        relatedId: "queue",
        declared: true,
        static: false,
        observed: true,
        status: "PERSPECTIVE_GAP",
      },
    ]);
    expect(comparison.map((row) => perspectiveStatusLabel(row.status))).toEqual(
      ["Las vistas coinciden", "Las vistas no coinciden"],
    );
  });

  it("distinguishes authenticated provider projections from relayed refs", () => {
    expect(
      externalRefVerification({
        authority: "MIRRORED_PROJECTION",
        metadata: {
          _akpProvenance: {
            observationSource: "AUTHENTICATED_PROVIDER_ADAPTER",
            providerVerified: true,
            providerHealth: "DEGRADED",
            lifecycle: "ACTIVE",
          },
        },
      }),
    ).toEqual({
      status: "PROVIDER_VERIFIED",
      label: "Verificado directamente con la herramienta de origen",
      providerHealth: "DEGRADED",
      lifecycle: "ACTIVE",
    });

    expect(
      externalRefVerification({
        authority: "REFERENCE",
        metadata: {
          _akpProvenance: {
            observationSource: "RELAYED_CLIENT",
            providerVerified: false,
          },
        },
      }),
    ).toMatchObject({
      status: "RELAYED_UNVERIFIED",
      label:
        "Enviado por un cliente, sin verificar con la herramienta de origen",
    });
  });

  it("does not infer a relation from unrelated activity", () => {
    const event = {
      id: "3",
      objectRefId: "other",
      targetRefId: null,
      action: "UPDATED",
      derivation: "SOURCE_EXPLICIT",
    };

    expect(relationDirection(event, "ticket")).toBe("NONE");
    expect(relatedObjectId(event, "ticket")).toBeNull();
    expect(relationDirectionLabel("NONE")).toBe("—");
  });
});

describe("how an element ended", () => {
  const event = (
    action: string,
    occurredAt: string,
    objectRefId = "ticket",
    targetRefId: string | null = null,
  ) => ({
    id: `${action}-${occurredAt}`,
    objectRefId,
    targetRefId,
    action,
    derivation: "SOURCE_EXPLICIT",
    occurredAt,
  });

  it("does not call an element resolved because it resolved another", () => {
    const events = [event("RESOLVED", "2026-01-02", "change", "ticket")];
    expect(endingEvent(events, "change")).toBeNull();
    expect(endingEvent(events, "ticket")?.action).toBe("RESOLVED");
  });

  it("lets a later reopening cancel an earlier end", () => {
    const closed = event("CLOSED", "2026-01-02");
    expect(endingEvent([closed], "ticket")).toBe(closed);
    expect(
      endingEvent([closed, event("REOPENED", "2026-01-03")], "ticket"),
    ).toBeNull();
    expect(
      endingEvent([event("REOPENED", "2026-01-01"), closed], "ticket"),
    ).toBe(closed);
  });

  it("writes a relation in the direction it was recorded", () => {
    const relation = {
      ...event("LINKED", "2026-01-02", "service", "queue"),
      relationKind: "DEPENDS_ON",
    };
    expect(relationSentence(relation, "service", "Cola")).toBe(
      "Este elemento depende de «Cola».",
    );
    expect(relationSentence(relation, "queue", "Cobros")).toBe(
      "«Cobros» depende de este elemento.",
    );
    expect(
      relationSentence({ ...relation, relationKind: "RULE" }, "service", "R"),
    ).toBeNull();
  });
});
