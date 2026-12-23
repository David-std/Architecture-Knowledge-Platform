import { API_OPERATIONS_JSON } from "./api-operations.data.js";

/** The part of JSON Schema that the contract uses to describe an input. */
export interface InputSchema {
  type?: string | string[];
  enum?: unknown[];
  items?: InputSchema;
  properties?: Record<string, InputSchema>;
  required?: string[];
  description?: string;
  [key: string]: unknown;
}

export interface ApiInput {
  name: string;
  required: boolean;
  description?: string;
  schema: InputSchema;
}

/** Something AKP does, as contracts/openapi.yaml describes it. */
export interface ApiOperation {
  id: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  route: string;
  /** What it is called on the command line: "source retire". */
  command: string;
  summary: string;
  /** What an agent needs to do it; null when only a person can. */
  agentAction: string | null;
  path: ApiInput[];
  query: ApiInput[];
  body: InputSchema | null;
}

let parsed: readonly ApiOperation[] | undefined;

/** Every operation that has a command. */
export function apiOperations(): readonly ApiOperation[] {
  return (parsed ??= API_OPERATIONS_JSON.map(
    (line) => JSON.parse(line) as ApiOperation,
  ));
}

/** Questions sent with POST: they change nothing. */
const ASKING_POST =
  /^\/v1\/(?:search|answer|context|source-passages\/search|identity\/check|schema\/profiles\/(?:validate|diff)|code\/(?!knowledge-links).*|sessions\/\{id\}\/bootstrap|context-fabric\/(?:peers\/\{id\}\/query|federation\/fanout))$/u;

export const operationReads = (operation: ApiOperation): boolean =>
  operation.method === "GET" ||
  (operation.method === "POST" && ASKING_POST.test(operation.route));

/** Verbs whose effect another command does not undo. */
const FINAL_VERB =
  /(?:^| )(?:remove|remove-person|retire|revoke|revoke-issued|revoke-credential|rollback|invalidate|reset|rebuild|uninvite)$/u;

export const operationIsFinal = (operation: ApiOperation): boolean =>
  !operationReads(operation) &&
  (operation.method === "DELETE" || FINAL_VERB.test(operation.command));

export class OperationInputError extends Error {
  constructor(
    readonly code: "MISSING" | "UNKNOWN",
    readonly names: string[],
  ) {
    super(`${code}: ${names.join(", ")}`);
    this.name = "OperationInputError";
  }
}

/** The request that does an operation with these inputs, all in one object. */
export function operationRequest(
  operation: ApiOperation,
  input: Readonly<Record<string, unknown>>,
): {
  method: ApiOperation["method"];
  route: string;
  body?: Record<string, unknown>;
} {
  const given = new Map(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
  const missing: string[] = [];
  const take = (name: string, required: boolean): unknown => {
    const value = given.get(name);
    if (value === undefined && required) missing.push(name);
    return value;
  };
  const used = new Set<string>();
  let route = operation.route;
  for (const { name } of operation.path) {
    used.add(name);
    const value = take(name, true);
    // A dot alone would be read as a step up the address.
    const segment = encodeURIComponent(String(value ?? "")).replace(
      /^\.{1,2}$/u,
      "",
    );
    if (value !== undefined && !segment) missing.push(name);
    route = route.replace(`{${name}}`, segment);
  }
  const query = new URLSearchParams();
  for (const { name, required } of operation.query) {
    used.add(name);
    const value = take(name, required);
    if (value !== undefined)
      query.set(name, Array.isArray(value) ? value.join(",") : String(value));
  }
  const properties = operation.body?.properties;
  const body: Record<string, unknown> = {};
  if (operation.body) {
    for (const name of operation.body.required ?? []) take(name, true);
    for (const [name, value] of given)
      if (properties ? Object.hasOwn(properties, name) : !used.has(name)) {
        used.add(name);
        body[name] = value;
      }
  }
  const unknown = [...given.keys()].filter((name) => !used.has(name));
  if (unknown.length) throw new OperationInputError("UNKNOWN", unknown);
  if (missing.length)
    throw new OperationInputError("MISSING", [...new Set(missing)]);
  return {
    method: operation.method,
    route: query.size ? `${route}?${query.toString()}` : route,
    ...(operation.body ? { body } : {}),
  };
}
