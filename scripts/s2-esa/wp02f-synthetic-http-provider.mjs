/**
 * WP02F — isolated HTTP-test-only synthetic provider.
 * Input may contain private SOURCE, but no SOURCE/question/model bytes ever
 * enter receipts. There is no network, Ollama, GPU or external provider call.
 */
const fail = (reason) => {
  throw Error("WP02F_SYNTH_PROVIDER_" + reason);
};
const check = (ok, reason) => {
  if (!ok) fail(reason);
};

export const FAULT_KINDS = Object.freeze([
  "VALID_ACTOR_CITED",
  "UNKNOWN_CITATION",
  "ACTOR_OMITTED",
  "MALFORMED_CITATION_TYPE",
  "INVALID_JSON",
  "MIXED_CITATION_AND_ACTOR",
  "EXACT_ABSTENTION",
  "ACTOR_PRESENT_NEGATED_RELATION",
]);

function envelope(content) {
  return new TextEncoder().encode(
    JSON.stringify({
      done: true,
      done_reason: "stop",
      prompt_eval_count: 220,
      eval_count: 24,
      message: { role: "assistant", content },
    }),
  );
}

/**
 * The last argument is an ordinal of *actual authorized provider calls*,
 * not a case ID, source family, language or vocabulary. Nothing is tailored
 * to case 64/88 or to a particular actor/source.
 */
export function makeSyntheticHttpWriterResponse({
  requestBytes,
  sectionToDocument,
  sourceActorByDocument,
  callOrdinal,
}) {
  check(
    requestBytes instanceof Uint8Array &&
      requestBytes.byteLength > 0 &&
      requestBytes.byteLength <= 65536,
    "REQUEST_BYTES_INVALID",
  );
  check(
    sectionToDocument instanceof Map && sourceActorByDocument instanceof Map,
    "AUTHORITY_MAP_INVALID",
  );
  check(
    Number.isSafeInteger(callOrdinal) && callOrdinal >= 0,
    "ORDINAL_INVALID",
  );
  let request;
  try {
    request = JSON.parse(
      new TextDecoder("utf8", { fatal: true }).decode(requestBytes),
    );
  } catch {
    fail("REQUEST_JSON_INVALID");
  }
  const allowed =
    request?.format?.properties?.statements?.items?.properties?.citationId
      ?.enum;
  check(
    Array.isArray(allowed) &&
      allowed.length >= 1 &&
      allowed.length <= 4 &&
      allowed.every((x) => typeof x === "string" && /^SECTION[1-4]$/u.test(x)),
    "FROZEN_CITATION_SCHEMA_REQUIRED",
  );
  check(
    request.stream === false &&
      request.options?.num_ctx === 4096 &&
      request.format?.required?.join(",") === "statements,abstained",
    "CANONICAL_CONTRACT_CHANGED",
  );
  const first = allowed[0];
  const authoritativeDoc = sectionToDocument.get(first);
  const actor = authoritativeDoc
    ? sourceActorByDocument.get(authoritativeDoc)
    : null;
  check(
    typeof actor === "string" && actor.length > 0 && actor.length < 256,
    "FIRST_CITATION_ACTOR_NOT_BOUND",
  );
  const scenario = FAULT_KINDS[callOrdinal % FAULT_KINDS.length];
  const claim = (text, citationId) => ({ text, citationId });
  let content;
  switch (scenario) {
    case "VALID_ACTOR_CITED":
      content = {
        statements: [claim(actor + " completed a synthetic record.", first)],
        abstained: false,
      };
      break;
    case "UNKNOWN_CITATION":
      content = {
        statements: [
          claim(actor + " completed a synthetic record.", "SECTION16"),
        ],
        abstained: false,
      };
      break;
    case "ACTOR_OMITTED":
      content = {
        statements: [claim("A synthetic record was updated.", first)],
        abstained: false,
      };
      break;
    case "MALFORMED_CITATION_TYPE":
      content = {
        statements: [claim(actor + " completed a synthetic record.", 123)],
        abstained: false,
      };
      break;
    case "INVALID_JSON":
      content = '{"statements":[';
      break;
    case "MIXED_CITATION_AND_ACTOR":
      content = {
        statements: [
          claim("A synthetic record was updated.", first),
          claim(actor + " completed a synthetic record.", "SECTION16"),
        ],
        abstained: false,
      };
      break;
    case "EXACT_ABSTENTION":
      content = { statements: [], abstained: true };
      break;
    case "ACTOR_PRESENT_NEGATED_RELATION":
      content = {
        statements: [
          claim(actor + " did not complete the synthetic record.", first),
        ],
        abstained: false,
      };
      break;
    default:
      fail("SCENARIO_UNSUPPORTED");
  }
  return Object.freeze({
    scenario,
    responseBytes: envelope(
      typeof content === "string" ? content : JSON.stringify(content),
    ),
    usesOriginalRealSourceProse: false,
    realModelCalls: 0,
    externalHttpCalls: 0,
  });
}
