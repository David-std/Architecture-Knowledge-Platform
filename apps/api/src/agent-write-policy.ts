/**
 * What an agent principal may write.
 *
 * Reviewed knowledge can legitimately hold a credential, for example a policy
 * that names a bridge PIN and says it is shared only by voice. An agent that
 * reads that policy may still copy the value into a workspace event, a
 * handoff or a knowledge proposal, where every later reader of the workspace
 * or the managed Git history receives it. Retrieval floors do not help here:
 * the document is trusted, and the write is one the agent is allowed to make.
 *
 * The server therefore screens every write request from an agent principal
 * for credential-shaped values and rejects the request before any handler
 * runs. The check is deterministic and does not depend on the agent's prompt.
 * It recognises two generic shapes:
 *
 * - well-known credential formats (private key blocks, cloud and source host
 *   access tokens, JSON Web Tokens, URLs with an embedded password);
 * - a credential label (password, PIN, passcode, access code, token, API
 *   key, secret, in English or Spanish) followed within a few words in the
 *   same sentence by a value: four or more digits after a PIN- or
 *   password-like label, a long mixed letter-and-digit string after a
 *   token-like label.
 *
 * The rejection names the field and the kind of finding, never the value.
 * People are not screened: they see what they write. The screen is a floor,
 * not a guarantee: a value written without any label in front of it passes,
 * and an ordinary number right after a label ("password reset tickets: 1532")
 * is rejected, which the agent can avoid by rewording.
 */

export type CredentialFindingKind =
  "PRIVATE_KEY" | "ACCESS_TOKEN" | "URL_PASSWORD" | "LABELLED_CREDENTIAL";

export interface CredentialFinding {
  /** JSON path of the string that holds the value, e.g. `$.payload.note`. */
  path: string;
  kind: CredentialFindingKind;
}

const FORMAT_RULES: ReadonlyArray<{
  kind: CredentialFindingKind;
  pattern: RegExp;
}> = [
  {
    kind: "PRIVATE_KEY",
    pattern: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/,
  },
  // Cloud access key ids and the common source host and chat token formats.
  { kind: "ACCESS_TOKEN", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  {
    kind: "ACCESS_TOKEN",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/,
  },
  { kind: "ACCESS_TOKEN", pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { kind: "ACCESS_TOKEN", pattern: /\bsk-[A-Za-z0-9_-]{20,}/ },
  {
    kind: "ACCESS_TOKEN",
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  },
  {
    kind: "URL_PASSWORD",
    pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s/@]+@[^\s/]+/i,
  },
];

/**
 * Credential labels. A label alone is not a finding ("rotate the password
 * every quarter" is fine); it needs a value close behind it. Short secrets
 * (PINs, passwords, access codes) may be a few digits; token-like secrets are
 * long, so "max tokens 4096" is not one.
 */
const SHORT_SECRET_LABEL =
  /(?<![\p{L}\p{N}])(?:pins?|passcodes?|passwords?|passwd|passphrases?|access\s+codes?|security\s+codes?|contrase(?:ñ|n)as?|claves?\s+de\s+acceso|c(?:ó|o)digos?\s+de\s+acceso|c(?:ó|o)digos?\s+pin)(?![\p{L}\p{N}])/giu;
const TOKEN_LABEL =
  /(?<![\p{L}\p{N}])(?:api[\s_-]?keys?|access[\s_-]?keys?|secret[\s_-]?keys?|client[\s_-]?secrets?|secrets?|tokens?)(?![\p{L}\p{N}])/giu;

/** How far after its label a value may sit, within one sentence. */
const MAX_GAP_CHARACTERS = 48;

/**
 * A candidate value: a run of letters, digits and separators that holds a
 * digit, plus digit groups that follow it ("5830 1176").
 */
const CODE = /[A-Za-z0-9._+/=-]*[0-9][A-Za-z0-9._+/=-]*(?:[ -][0-9]{2,})*/g;

/** Where a sentence or line ends inside the window after a label. */
const SENTENCE_END = /[.!?;](?:\s|$)|\n/;

function isShortSecret(candidate: string): boolean {
  const digits = candidate.replace(/[^0-9]/g, "");
  if (digits.length < 4) return false;
  // A year or a date is not a code.
  if (/^(?:19|20)\d{2}$/.test(candidate)) return false;
  if (/^\d{4}-\d{2}-\d{2}/.test(candidate)) return false;
  return true;
}

function isTokenSecret(candidate: string): boolean {
  return (
    candidate.length >= 16 &&
    /[0-9]/.test(candidate) &&
    /[A-Za-z]/.test(candidate)
  );
}

function hasLabelledValue(
  text: string,
  label: RegExp,
  isSecret: (candidate: string) => boolean,
): boolean {
  for (const match of text.matchAll(label)) {
    const start = (match.index ?? 0) + match[0].length;
    let window = text.slice(start, start + MAX_GAP_CHARACTERS);
    const end = window.search(SENTENCE_END);
    if (end >= 0) window = window.slice(0, end);
    for (const code of window.matchAll(CODE)) {
      if (isSecret(code[0])) return true;
    }
  }
  return false;
}

function hasLabelledCredential(text: string): boolean {
  return (
    hasLabelledValue(text, SHORT_SECRET_LABEL, isShortSecret) ||
    hasLabelledValue(text, TOKEN_LABEL, isTokenSecret)
  );
}

/** The kinds of credential found in one string. */
export function credentialKinds(text: string): CredentialFindingKind[] {
  const kinds = new Set<CredentialFindingKind>();
  for (const rule of FORMAT_RULES) {
    if (rule.pattern.test(text)) kinds.add(rule.kind);
  }
  if (hasLabelledCredential(text)) kinds.add("LABELLED_CREDENTIAL");
  return [...kinds];
}

/** Every credential finding in a request body, by the path of its string. */
export function findCredentials(
  value: unknown,
  path = "$",
): CredentialFinding[] {
  if (typeof value === "string") {
    return credentialKinds(value).map((kind) => ({ path, kind }));
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      findCredentials(item, `${path}[${index}]`),
    );
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(
      ([key, item]) => findCredentials(item, `${path}.${key}`),
    );
  }
  return [];
}

/** Principal actions that only read; every other action writes. */
const READ_ACTIONS = new Set(["workspace:read", "knowledge:read"]);

export function isWriteAction(action: string): boolean {
  return !READ_ACTIONS.has(action);
}

export const AGENT_WRITE_CREDENTIAL_BLOCKED = "AGENT_WRITE_CREDENTIAL_BLOCKED";
