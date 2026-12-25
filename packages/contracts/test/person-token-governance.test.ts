import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  GOVERNANCE_TOOL_ACTIONS,
  governanceRouteAction,
  mayRunGovernanceActions,
} from "../src/person-token-governance.js";

describe("person-token governance rule", () => {
  it("names the governance action of every governance route", () => {
    expect(governanceRouteAction("POST", "/v1/reviews/r-1/decision")).toBe(
      "review:decide",
    );
    expect(governanceRouteAction("post", "/v1/reviews/r-1/submit")).toBe(
      "review:submit",
    );
    expect(governanceRouteAction("POST", "/v1/reviews/r-1/revise")).toBe(
      "review:revise",
    );
    expect(governanceRouteAction("POST", "/v1/ingest")).toBe("source:submit");
    expect(governanceRouteAction("POST", "/v1/ingest/upload")).toBe(
      "source:submit",
    );
    expect(governanceRouteAction("POST", "/v1/reindex")).toBe("index:rebuild");
    expect(governanceRouteAction("POST", "/v1/evals/run")).toBe("eval:run");
    expect(governanceRouteAction("POST", "/v1/evals/benchmark")).toBe(
      "eval:benchmark",
    );
    expect(
      governanceRouteAction(
        "POST",
        "/v1/ticket-write-back/intents/i-1/decision",
      ),
    ).toBe("ticket-write:decide");
  });

  it("leaves reads and other writes alone", () => {
    for (const [method, path] of [
      ["GET", "/v1/reviews/r-1/decision"],
      ["GET", "/v1/ingest/job-1"],
      ["POST", "/v1/ingest/job-1/retry"],
      ["POST", "/v1/proposals"],
      ["POST", "/v1/search"],
      ["POST", "/v1/reviews/r-1/decision/extra"],
    ] as const)
      expect(governanceRouteAction(method, path), path).toBeNull();
  });

  it("lets only a person's Web session and agent principals run them", () => {
    expect(
      mayRunGovernanceActions({
        principalKind: "HUMAN",
        authenticationKind: "WEB_SESSION",
      }),
    ).toBe(true);
    expect(
      mayRunGovernanceActions({
        principalKind: "AGENT_PROCESS",
        authenticationKind: "PRINCIPAL_TOKEN",
      }),
    ).toBe(true);
    for (const credential of [
      { principalKind: "HUMAN", authenticationKind: "API_TOKEN" },
      { principalKind: "HUMAN", authenticationKind: undefined },
      { principalKind: "MAINTENANCE_JOB", authenticationKind: "WEB_SESSION" },
      { principalKind: null, authenticationKind: null },
    ])
      expect(mayRunGovernanceActions(credential)).toBe(false);
  });

  it("lets a person's API token run them only when the team policy allows it", () => {
    const token = { principalKind: "HUMAN", authenticationKind: "API_TOKEN" };
    expect(
      mayRunGovernanceActions({ ...token, personTokenGovernanceAllowed: true }),
    ).toBe(true);
    expect(
      mayRunGovernanceActions({
        ...token,
        personTokenGovernanceAllowed: false,
      }),
    ).toBe(false);
    expect(
      mayRunGovernanceActions({
        principalKind: "MAINTENANCE_JOB",
        authenticationKind: "API_TOKEN",
        personTokenGovernanceAllowed: true,
      }),
    ).toBe(false);
  });

  it("covers every MCP governance tool with an HTTP governance action", () => {
    const routeActions = new Set(
      [
        ["POST", "/v1/reviews/x/submit"],
        ["POST", "/v1/reviews/x/revise"],
        ["POST", "/v1/reviews/x/decision"],
        ["POST", "/v1/ingest"],
        ["POST", "/v1/reindex"],
        ["POST", "/v1/evals/run"],
        ["POST", "/v1/evals/benchmark"],
        ["POST", "/v1/ticket-write-back/intents/x/decision"],
        ["POST", "/v1/sessions/x/ticket-actions"],
      ].map(([method, path]) => governanceRouteAction(method!, path!)),
    );
    for (const action of Object.values(GOVERNANCE_TOOL_ACTIONS))
      expect(routeActions.has(action), action).toBe(true);
  });

  it("matches the governance operations the OpenAPI contract marks", () => {
    const openapi = readFileSync(
      new URL("../../../contracts/openapi.yaml", import.meta.url),
      "utf8",
    ).split(/\r?\n/u);
    const marked = new Map<string, string>();
    const unmarked: string[] = [];
    let path = "";
    let method = "";
    let action: string | null = null;
    const close = () => {
      if (!path || !method) return;
      const key = `${method.toUpperCase()} ${path.replace(/\{[^}]+\}/gu, "x")}`;
      if (action) marked.set(key, action);
      else unmarked.push(key);
    };
    for (const line of openapi) {
      const pathMatch = /^  (\/\S+):$/u.exec(line);
      const methodMatch = /^    (get|post|put|patch|delete):$/u.exec(line);
      const actionMatch = /^      x-akp-governance-action: (\S+)$/u.exec(line);
      if (pathMatch || methodMatch || /^\S/u.test(line)) {
        close();
        action = null;
        method = methodMatch ? methodMatch[1]! : "";
        if (pathMatch) path = pathMatch[1]!;
        if (/^\S/u.test(line)) path = "";
      }
      if (actionMatch) action = actionMatch[1]!;
    }
    close();
    expect(marked.size).toBe(20);
    for (const [key, declared] of marked) {
      const [routeMethod, routePath] = key.split(" ");
      expect(governanceRouteAction(routeMethod!, routePath!), key).toBe(
        declared,
      );
    }
    for (const key of unmarked) {
      const [routeMethod, routePath] = key.split(" ");
      expect(governanceRouteAction(routeMethod!, routePath!), key).toBeNull();
    }
  });
});
