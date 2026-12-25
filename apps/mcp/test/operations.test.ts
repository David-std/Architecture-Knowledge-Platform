import { apiOperations, operationReads } from "@akp/contracts";
import { describe, expect, it } from "vitest";
import {
  findOperations,
  mcpOperations,
  operationNamed,
  requestOf,
} from "../src/operations.js";

describe("operations without a tool of their own", () => {
  it("finds them by what they do, and says what they take", () => {
    const { operations } = findOperations({
      search: "create space",
      limit: 5,
    }) as { operations: Array<{ operation: string; use: string }> };
    expect(operations[0]).toMatchObject({
      operation: "space create",
      use: "akp_run_operation",
    });
    expect(
      findOperations({ operation: "space create", limit: 5 }),
    ).toMatchObject({
      input: {
        organizationId: { required: true },
        name: { required: true },
        visibility: { required: false },
      },
    });
  });

  it("builds the request from one object", () => {
    expect(
      requestOf(
        "space create",
        { organizationId: "a/b", name: "Course" },
        "CHANGE",
      ),
    ).toEqual({
      method: "POST",
      route: "/v1/organizations/a%2Fb/spaces",
      body: { name: "Course" },
    });
    expect(requestOf("audit list", { limit: 5 }, "READ").route).toBe(
      "/v1/audit-events?limit=5",
    );
  });

  it("refuses what is missing, unknown or tries to climb", () => {
    expect(() => requestOf("space create", { name: "x" }, "CHANGE")).toThrow(
      "AKP_OPERATION_INPUT_MISSING: organizationId",
    );
    expect(() => requestOf("audit list", { other: 1 }, "READ")).toThrow(
      "AKP_OPERATION_INPUT_UNKNOWN: other",
    );
    expect(() => requestOf("source show", { id: ".." }, "READ")).toThrow(
      "AKP_OPERATION_INPUT_MISSING: id",
    );
  });

  it("does not change anything as a read", () => {
    for (const operation of mcpOperations())
      expect(() =>
        requestOf(
          operation.command,
          {},
          operationReads(operation) ? "CHANGE" : "READ",
        ),
      ).toThrow(/AKP_OPERATION_(?:READS|CHANGES)/u);
  });

  it("keeps secrets shown once out of the conversation", () => {
    for (const command of [
      "agent issue",
      "person invite",
      "auth print-access-token",
    ]) {
      expect(apiOperations().some((entry) => entry.command === command)).toBe(
        true,
      );
      expect(() => operationNamed(command)).toThrow("AKP_OPERATION_UNKNOWN");
    }
  });
});
