/**
 * What the process ends with. Scripts and agents branch on these numbers, so
 * they do not change between versions.
 */
export const EXIT = {
  OK: 0,
  FAILED: 1,
  USAGE: 2,
  NOT_SIGNED_IN: 3,
  NOT_ALLOWED: 4,
  NOT_FOUND: 5,
  CONFLICT: 6,
  UNAVAILABLE: 7,
  TIMED_OUT: 8,
} as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export class CliError extends Error {
  readonly code: string;
  readonly exitCode: ExitCode;
  readonly hint: string | undefined;
  readonly status: number | undefined;
  readonly details: unknown;

  constructor(input: {
    code: string;
    message: string;
    exitCode?: ExitCode;
    hint?: string | undefined;
    status?: number | undefined;
    details?: unknown;
  }) {
    super(input.message);
    this.name = "CliError";
    this.code = input.code;
    this.exitCode = input.exitCode ?? EXIT.FAILED;
    this.hint = input.hint;
    this.status = input.status;
    this.details = input.details;
  }
}

export const usage = (message: string, hint?: string) =>
  new CliError({ code: "USAGE", message, exitCode: EXIT.USAGE, hint });

/** What each refusal of the server means and what to do about it. */
const REFUSALS: Readonly<Record<string, readonly [string, string?]>> = {
  CONNECTION_NOT_VALID: [
    "This connection no longer works: it was disconnected, or not used for too long.",
    "Run 'akp auth login' to connect again.",
  ],
  CONNECTION_DORMANT: [
    "This space does not accept a connection that has not been used for so long.",
    "Run 'akp auth login' to connect again.",
  ],
  CONNECTION_REVOKED_IN_BASE: [
    "An administrator revoked this agent in the base.",
    "Ask them, or connect again with 'akp auth login'.",
  ],
  BASE_NOT_AVAILABLE: [
    "That base does not exist or this connection does not reach it.",
    "Run 'akp base list' to see the ones it reaches.",
  ],
  PRINCIPAL_ROUTE_DENIED: [
    "Agents cannot do this, or this connection was not given that action.",
    "A person does it in the console, or with a session of their own: 'akp auth login --as-me'.",
  ],
  PERSON_TOKEN_GOVERNANCE_DENIED: [
    "Your team does not let this be done with a token, only in the console.",
    "Do it in the console, or have an administrator allow it in Team policies.",
  ],
  TEAM_POLICY_DENIED: [
    "A policy of the team does not allow it in this base.",
    "An administrator decides it in Team policies.",
  ],
  AGENT_WRITE_CREDENTIAL_BLOCKED: [
    "It contains something that looks like a password or a key, and agents may not write those.",
    "Say where the secret is kept instead of what it is.",
  ],
  PERMISSION_DENIED: ["Your role does not allow it."],
  SPACE_ACCESS_DENIED: ["You have no access to that space, or not for this."],
  PATH_SCOPE_DENIED: ["Your access does not cover the whole base."],
  INVALID_TOKEN: [
    "The credential is not valid.",
    "Run 'akp auth login', or check AKP_API_TOKEN.",
  ],
  AUTHENTICATION_REQUIRED: ["Sign in first.", "Run 'akp auth login'."],
  UPLOAD_MEDIA_NOT_ACCEPTED: [
    "That type of file is not accepted, or its content does not match its name.",
    "Accepted: PDF, Word, PowerPoint, Excel, images, audio, Markdown, text, CSV and HTML.",
  ],
  FST_ERR_CTP_BODY_TOO_LARGE: [
    "The file is larger than this server accepts.",
    "Split it, or ask whoever runs the server to raise AKP_UPLOAD_MAX_BYTES.",
  ],
  CONTEXT_REVISION_CHANGED: [
    "The knowledge changed since the session began.",
    "Run the command again: a new session is opened for it.",
  ],
  REQUEST_LIMIT_REACHED: [
    "Too many requests in a minute.",
    "Wait a moment and try again.",
  ],
};

const exitForStatus = (status: number): ExitCode =>
  status === 401
    ? EXIT.NOT_SIGNED_IN
    : status === 403
      ? EXIT.NOT_ALLOWED
      : status === 404 || status === 410
        ? EXIT.NOT_FOUND
        : status === 409
          ? EXIT.CONFLICT
          : status === 400 || status === 422
            ? EXIT.USAGE
            : status === 429 || status >= 500
              ? EXIT.UNAVAILABLE
              : EXIT.FAILED;

/** The error for an answer of the API that is not a success. */
export function apiError(status: number, body: unknown): CliError {
  const record =
    body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const code = typeof record.code === "string" ? record.code : `HTTP_${status}`;
  const known = Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : undefined;
  const said = [record.detail, record.message, record.guidance].find(
    (value): value is string => typeof value === "string",
  );
  return new CliError({
    code,
    status,
    message:
      known?.[0] ??
      said ??
      (status === 404
        ? "It does not exist, or you cannot see it."
        : `The server answered ${status} (${code}).`),
    hint: known?.[1],
    exitCode: exitForStatus(status),
    details: body,
  });
}
