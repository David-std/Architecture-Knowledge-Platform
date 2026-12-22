import { describe, expect, it } from "vitest";
import { connectorState, retryText, type ConnectorState } from "./connectors";

const NOW = new Date("2026-06-01T12:00:00Z");
const connector = (values: Partial<ConnectorState> = {}): ConnectorState => ({
  state: "ACTIVE",
  source_system: "tablero",
  descriptor: {},
  last_event_at: "2026-06-01T11:59:00Z",
  pending_events: 0,
  gap_events: 0,
  retry_events: 0,
  rejected_events: 0,
  uncertain_acl_objects: 0,
  ...values,
});

describe("connectorState", () => {
  it("is up to date only when nothing is waiting, hidden or late", () => {
    expect(connectorState(connector(), NOW).label).toBe("Al día");
    expect(connectorState(connector({ last_event_at: null }), NOW).label).toBe(
      "Sin datos todavía",
    );
    for (const values of [
      { pending_events: 1 },
      { uncertain_acl_objects: 2 },
      { withheld_objects: 1 },
      { connector_mode: "PROVIDER_PULL", provider_health: "DEGRADED" },
      { descriptor: { freshnessSlaSeconds: 10 } },
    ])
      expect(connectorState(connector(values), NOW).label).toBe(
        "No está al día",
      );
  });

  it("explains a failure, its effect and the next step", () => {
    const failed = connector({
      pending_events: 1,
      retry_events: 1,
      last_error_code: "PROVIDER_TIMEOUT",
    });
    const { tone, problems } = connectorState(failed, NOW);
    expect(tone).toBe("attention");
    expect(problems).toHaveLength(1);
    expect(problems[0]!.what).toContain("tardó demasiado");
    expect(problems[0]!.next).toContain("reintentará");
    expect(retryText(failed)).toContain("no recibe la hora");
  });

  it("does not guess an unknown error and treats a lost change as critical", () => {
    const lost = connectorState(
      connector({ rejected_events: 1, last_error_code: "ODD_FAILURE" }),
      NOW,
    );
    expect(lost.tone).toBe("critical");
    expect(lost.summary).toContain("detalle técnico");
  });
});
