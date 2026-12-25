import {
  OperationInputError,
  apiOperations,
  operationIsFinal,
  operationReads,
  operationRequest,
  type ApiOperation,
} from "@akp/contracts";

/**
 * What stays out of the conversation with a model: secrets shown once,
 * signing in, and files, which have a tool or a command of their own.
 */
const OUTSIDE = new Set([
  "issueAgentProcessCredential",
  "createInvitation",
  "startDeviceSignIn",
  "completeDeviceSignIn",
  "readDeviceSignIn",
  "exchangeConnection",
  "readOwnConnection",
  "revokeOwnConnection",
  "listOwnConnectionSessions",
  // A token or a key never passes through a model.
  "connectTool",
  "checkToolAccount",
  "changeToolConnection",
  "setToolWriting",
  "updateSpaceModelRole",
  "uploadSource",
  "getSourceOriginal",
  "getModelTaskImage",
  "getSourcePageImage",
  "exportSanitizedAuditBundle",
  "exportRawEvidenceById",
  "exportRawEvidenceByLocator",
]);

/** The operations within reach; an agent's are the ones its actions allow. */
export const mcpOperations = (
  agentActions: readonly string[] | null = null,
): readonly ApiOperation[] =>
  apiOperations().filter(
    ({ id, agentAction }) =>
      !OUTSIDE.has(id) &&
      (agentActions === null ||
        (agentAction !== null && agentActions.includes(agentAction))),
  );

const words = (value: string) =>
  value
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word.length > 1);

function described(operation: ApiOperation) {
  return {
    operation: operation.command,
    summary: operation.summary,
    use: operationReads(operation) ? "akp_read_operation" : "akp_run_operation",
    ...(operationIsFinal(operation) ? { cannotBeUndone: true } : {}),
    who: operation.agentAction
      ? `an agent with ${operation.agentAction}, or a person`
      : "a person only",
  };
}

/** Finds operations by words, or describes one with everything it takes. */
export function findOperations(input: {
  search?: string | undefined;
  operation?: string | undefined;
  limit: number;
  agentActions?: readonly string[] | null;
}): unknown {
  if (input.operation) {
    const operation = operationNamed(input.operation);
    const place = (entries: ApiOperation["path"]) =>
      Object.fromEntries(
        entries.map(({ name, required, description, schema }) => [
          name,
          { ...schema, required, ...(description ? { description } : {}) },
        ]),
      );
    return {
      ...described(operation),
      input: {
        ...place(operation.path),
        ...place(operation.query),
        ...Object.fromEntries(
          Object.entries(operation.body?.properties ?? {}).map(
            ([name, schema]) => [
              name,
              {
                ...schema,
                required: operation.body?.required?.includes(name) ?? false,
              },
            ],
          ),
        ),
      },
      ...(operation.body && !operation.body.properties
        ? { bodySchema: operation.body }
        : {}),
    };
  }
  const wanted = words(input.search ?? "");
  const found = mcpOperations(input.agentActions)
    .map((operation) => {
      const command = words(operation.command);
      const rest = words(
        `${operation.summary} ${operation.id} ${operation.route}`,
      );
      return {
        operation,
        score: wanted.reduce(
          (sum, word) =>
            sum +
            (command.some((entry) => entry.startsWith(word)) ? 3 : 0) +
            (rest.some((entry) => entry.startsWith(word)) ? 1 : 0),
          0,
        ),
      };
    })
    .filter(({ score }) => score > 0 || !wanted.length)
    .sort((left, right) => right.score - left.score);
  return {
    total: found.length,
    operations: found
      .slice(0, input.limit)
      .map(({ operation }) => described(operation)),
    next: "Call again with operation to see what it takes.",
  };
}

export function operationNamed(name: string): ApiOperation {
  const wanted = name.trim().replace(/^akp /u, "").toLowerCase();
  const operation = mcpOperations().find(({ command }) => command === wanted);
  if (!operation)
    throw new Error(
      `AKP_OPERATION_UNKNOWN: there is no operation ${JSON.stringify(name)}; look for it with akp_find_operation.`,
    );
  return operation;
}

/** The request of an operation; a read never does what changes something. */
export function requestOf(
  name: string,
  input: Readonly<Record<string, unknown>>,
  only: "READ" | "CHANGE",
) {
  const operation = operationNamed(name);
  if (operationReads(operation) !== (only === "READ"))
    throw new Error(
      only === "READ"
        ? "AKP_OPERATION_CHANGES: this one changes something; use akp_run_operation."
        : "AKP_OPERATION_READS: this one only reads; use akp_read_operation.",
    );
  try {
    return operationRequest(operation, input);
  } catch (error) {
    if (error instanceof OperationInputError)
      throw new Error(
        `AKP_OPERATION_INPUT_${error.code}: ${error.names.join(", ")}; see what it takes with akp_find_operation.`,
        { cause: error },
      );
    throw error;
  }
}
