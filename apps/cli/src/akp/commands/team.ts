import { CliError, EXIT, usage } from "../errors.js";
import {
  change,
  option,
  several,
  text,
  within,
  type CommandSpec,
  type Context,
} from "../spec.js";
import { content, organizationId, spaceId } from "./knowledge.js";

const ROLES = [
  "VIEWER",
  "CONTRIBUTOR",
  "CURATOR",
  "REVIEWER",
  "ARCHITECT",
  "ADMIN",
] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

interface Session {
  id: string;
  purpose: string | null;
  vaultId: string;
}

/** The session a command is about, by its identifier or its purpose. */
export async function session(
  context: Context,
  wanted: string,
): Promise<{ id: string; baseId: string }> {
  const { sessions } = await sessionsOf(context);
  const found = sessions.filter(
    ({ id, purpose }) =>
      id === wanted ||
      purpose?.toLocaleLowerCase() === wanted.toLocaleLowerCase(),
  );
  if (found.length === 1)
    return { id: found[0]!.id, baseId: found[0]!.vaultId };
  if (found.length)
    throw usage(
      `Several sessions are called ${wanted}.`,
      `Use the identifier of one: ${found.map(({ id }) => id).join(", ")}.`,
    );
  throw new CliError({
    code: "SESSION_NOT_FOUND",
    message: `You do not take part in a session called ${wanted}.`,
    hint: "Run 'akp session list' to see yours.",
    exitCode: EXIT.NOT_FOUND,
  });
}

const sessionsOf = (context: Context) =>
  context.client.signedInAs === "AGENT"
    ? context.client.call<{ sessions: Session[] }>(
        "/v1/connections/self/sessions",
        { asConnection: true },
      )
    : context.client.call<{ sessions: Session[] }>("/v1/sessions");

const SESSION = {
  name: "session",
  description: "Identifier or purpose of the session",
} as const;

async function inSession<T = unknown>(
  context: Context,
  method: string,
  route: (id: string) => string,
  body?: unknown,
): Promise<T> {
  const { id, baseId } = await session(context, text(context, 0));
  const where = { baseId, sessionId: id };
  return method === "GET"
    ? context.client.call<T>(route(id), where)
    : change<T>(context, method, route(id), body, where);
}

interface Claim {
  workKey: string;
  status: string;
  fencingToken: number;
}

/** The turn of a claim: the server asks for it to know it is still yours. */
async function turnOf(context: Context, work: string): Promise<number> {
  const given = option(context, "turn");
  if (given) return Number(given);
  const state = await inSession<{ claims: Claim[] }>(
    context,
    "GET",
    (id) => `/v1/sessions/${id}/state`,
  );
  const claim = state.claims.find(
    ({ workKey, status }) => workKey === work && status === "ACTIVE",
  );
  if (!claim)
    throw new CliError({
      code: "CLAIM_NOT_FOUND",
      message: `Nobody has ${work} claimed.`,
      exitCode: EXIT.NOT_FOUND,
    });
  return claim.fencingToken;
}

interface Member {
  userId: string;
  email: string;
  displayName: string;
}

async function member(context: Context, organization: string, wanted: string) {
  const { members } = await context.client.call<{ members: Member[] }>(
    `/v1/organizations/${organization}/members`,
  );
  const found = members.find(
    ({ userId, email }) =>
      userId === wanted || email.toLowerCase() === wanted.toLowerCase(),
  );
  if (!found)
    throw new CliError({
      code: "PERSON_NOT_FOUND",
      message: `${wanted} is not in the organization.`,
      hint: "Run 'akp person list' to see who is.",
      exitCode: EXIT.NOT_FOUND,
    });
  return found;
}

const ORGANIZATION = {
  flags: "--organization <organization>",
  description: "Name or identifier; the only one without it",
} as const;

export const TEAM_COMMANDS: readonly CommandSpec[] = [
  {
    path: ["org", "list"],
    summary: "Your organizations and your role in each",
    audience: "PERSON",
    output: {
      rows: "organizations",
      columns: [
        { field: "name", title: "name" },
        { field: "role", title: "role" },
        { field: "members", title: "people" },
        { field: "id", title: "id" },
      ],
    },
    run: async ({ client }) => client.call("/v1/organizations"),
  },
  {
    path: ["org", "create"],
    summary: "Start an organization of which you are the owner",
    audience: "PERSON",
    writes: true,
    arguments: [{ name: "name", description: "Its name" }],
    run: async (context) =>
      change(context, "POST", "/v1/organizations", { name: text(context, 0) }),
  },
  {
    path: ["org", "rename"],
    summary: "Change the name of an organization",
    audience: "PERSON",
    writes: true,
    arguments: [{ name: "name", description: "Its new name" }],
    options: [ORGANIZATION],
    run: async (context) =>
      change(
        context,
        "PATCH",
        `/v1/organizations/${await organizationId(context, option(context, "organization"))}`,
        { name: text(context, 0) },
      ),
  },
  {
    path: ["space", "list"],
    summary: "The spaces of your organizations",
    audience: "PERSON",
    output: {
      rows: "spaces",
      columns: [
        { field: "name", title: "name" },
        { field: "organization", title: "organization" },
        { field: "roles", title: "your role" },
        { field: "bases", title: "bases" },
        { field: "id", title: "id" },
      ],
    },
    run: async ({ client }) => {
      const { organizations } = await client.call<{
        organizations: Array<{ name: string; spaces: object[] }>;
      }>("/v1/organizations");
      return {
        spaces: organizations.flatMap(({ name, spaces }) =>
          spaces.map((space) => ({ ...space, organization: name })),
        ),
      };
    },
  },
  {
    path: ["space", "create"],
    summary: "Create a space that you administer",
    audience: "PERSON",
    writes: true,
    arguments: [{ name: "name", description: "A course, a project, an area" }],
    options: [
      ORGANIZATION,
      { flags: "--private", description: "Only for the people you add" },
    ],
    run: async (context) =>
      change(
        context,
        "POST",
        `/v1/organizations/${await organizationId(context, option(context, "organization"))}/spaces`,
        {
          name: text(context, 0),
          visibility: context.options.private ? "PRIVATE" : "TEAM",
        },
      ),
  },
  {
    path: ["person", "list"],
    summary: "Who is in an organization and in which spaces",
    audience: "PERSON",
    options: [ORGANIZATION],
    output: {
      rows: "members",
      columns: [
        { field: "displayName", title: "name" },
        { field: "email", title: "e-mail" },
        { field: "role", title: "role" },
        { field: "userId", title: "id" },
      ],
    },
    run: async (context) =>
      context.client.call(
        `/v1/organizations/${await organizationId(context, option(context, "organization"))}/members`,
      ),
  },
  {
    path: ["person", "invite"],
    summary: "Create a link that brings someone into a space",
    audience: "PERSON",
    writes: true,
    arguments: [{ name: "email", description: "Their e-mail" }],
    options: [
      {
        flags: "--space <space>",
        description: "The space they enter",
        required: true,
      },
      {
        flags: "--role <role>",
        description: "What they can do in it",
        choices: ROLES,
        default: "CONTRIBUTOR",
      },
      {
        flags: "--days <days>",
        description: "How long the link works",
        number: true,
        default: 7,
      },
    ],
    run: async (context) => {
      const invited = await change<{
        token: string;
        invitation: { id: string; expiresAt: string };
      }>(context, "POST", "/v1/invitations", {
        spaceId: await spaceId(context, String(context.options.space)),
        email: text(context, 0),
        role: option(context, "role"),
        expiresInDays: Number(context.options.days),
      });
      return {
        email: text(context, 0),
        link: `${context.client.server}/invitacion#${invited.token}`,
        ...invited.invitation,
      };
    },
  },
  {
    path: ["person", "invitations"],
    summary: "Invitations of the spaces you administer",
    audience: "PERSON",
    output: {
      rows: "invitations",
      columns: [
        { field: "email", title: "e-mail" },
        { field: "spaceName", title: "space" },
        { field: "role", title: "role" },
        { field: "state", title: "state" },
        { field: "expiresAt", title: "expires" },
        { field: "id", title: "id" },
      ],
    },
    run: async ({ client }) => client.call("/v1/invitations"),
  },
  {
    path: ["person", "uninvite"],
    summary: "Withdraw an invitation: its link stops working",
    audience: "PERSON",
    writes: true,
    arguments: [
      { name: "invitation", description: "Identifier of the invitation" },
    ],
    run: async (context) =>
      change(context, "DELETE", `/v1/invitations/${within(text(context, 0))}`),
  },
  {
    path: ["person", "set-role"],
    summary: "Change what someone can do in a space",
    audience: "PERSON",
    writes: true,
    arguments: [
      { name: "person", description: "E-mail or identifier" },
      { name: "role", description: ROLES.join(", ") },
    ],
    options: [
      { flags: "--space <space>", description: "The space", required: true },
      ORGANIZATION,
    ],
    run: async (context) => {
      const role = text(context, 1).toUpperCase();
      if (!(ROLES as readonly string[]).includes(role))
        throw usage(`The role is one of ${ROLES.join(", ")}.`);
      const organization = await organizationId(
        context,
        option(context, "organization"),
      );
      const { userId } = await member(context, organization, text(context, 0));
      return change(
        context,
        "PUT",
        `/v1/spaces/${await spaceId(context, String(context.options.space))}/members/${userId}`,
        { role },
      );
    },
  },
  {
    path: ["person", "remove"],
    summary: "Take someone out of a space, or of the whole organization",
    audience: "PERSON",
    writes: true,
    arguments: [{ name: "person", description: "E-mail or identifier" }],
    options: [
      {
        flags: "--space <space>",
        description: "Only out of this space; out of everything without it",
      },
      ORGANIZATION,
      { flags: "--yes", description: "Do it: without this it only says what" },
    ],
    run: async (context) => {
      const organization = await organizationId(
        context,
        option(context, "organization"),
      );
      const person = await member(context, organization, text(context, 0));
      const space = option(context, "space");
      if (!context.options.yes && !context.global.dryRun)
        throw usage(
          `${person.displayName} (${person.email}) would lose access to ${space ?? "the whole organization"}, and their agents would be revoked.`,
          "Add --yes to do it.",
        );
      return change(
        context,
        "DELETE",
        space
          ? `/v1/spaces/${await spaceId(context, space)}/members/${person.userId}`
          : `/v1/organizations/${organization}/members/${person.userId}`,
      );
    },
  },
  {
    path: ["session", "list"],
    summary: "The work sessions you take part in",
    audience: "AGENT",
    output: {
      rows: "sessions",
      columns: [
        { field: "purpose", title: "purpose" },
        { field: "workStatus", title: "status" },
        { field: "vaultId", title: "base" },
        { field: "id", title: "id" },
      ],
    },
    run: sessionsOf,
  },
  {
    path: ["session", "create"],
    summary: "Open a work session for a team and its agents",
    audience: "PERSON",
    writes: true,
    arguments: [{ name: "purpose", description: "What the work is" }],
    run: async (context) => {
      const base = await context.client.base(context.global.base);
      return change(context, "POST", "/v1/sessions", {
        purpose: text(context, 0),
        spaceId: base.spaceId,
        vaultId: base.id,
      });
    },
  },
  {
    path: ["session", "show"],
    summary: "Who is in a session, what is claimed and what happened",
    audience: "AGENT",
    arguments: [SESSION],
    run: async (context) =>
      inSession(context, "GET", (id) => `/v1/sessions/${id}/state`),
  },
  {
    path: ["session", "note"],
    summary: "Write down a finding, a question or a blocker for the others",
    audience: "AGENT",
    writes: true,
    arguments: [
      SESSION,
      {
        name: "text",
        description: "What to say, @file, or - to read it piped",
      },
    ],
    options: [
      {
        flags: "--type <type>",
        description: "What it is",
        choices: ["FINDING", "QUESTION", "BLOCKER", "ARTIFACT", "NOTE"],
        default: "NOTE",
      },
    ],
    examples: [
      'akp session note "Final project" "The queue loses messages" --type FINDING',
    ],
    run: async (context) =>
      inSession(context, "POST", (id) => `/v1/sessions/${id}/events`, {
        eventType: option(context, "type"),
        payload: { summary: content(text(context, 1)).trim() },
      }),
  },
  {
    path: ["session", "claim"],
    summary: "Claim a piece of work so that nobody else does it",
    audience: "AGENT",
    writes: true,
    arguments: [
      SESSION,
      { name: "work", description: "Its name, such as api/login" },
    ],
    options: [
      {
        flags: "--minutes <minutes>",
        description: "For how long, up to 15; claim again to go on",
        number: true,
        default: 15,
      },
    ],
    run: async (context) =>
      inSession(context, "POST", (id) => `/v1/sessions/${id}/claims`, {
        workKey: text(context, 1),
        leaseSeconds: Math.min(Number(context.options.minutes) * 60, 900),
      }),
  },
  {
    path: ["session", "release"],
    summary: "Let go of a piece of work you had claimed",
    audience: "AGENT",
    writes: true,
    arguments: [
      SESSION,
      { name: "work", description: "The name you claimed it with" },
    ],
    options: [
      {
        flags: "--turn <turn>",
        description:
          "The fencingToken of the claim; the current one without it",
        number: true,
      },
    ],
    run: async (context) =>
      inSession(context, "POST", (id) => `/v1/sessions/${id}/claims/release`, {
        workKey: text(context, 1),
        fencingToken: await turnOf(context, text(context, 1)),
      }),
  },
  {
    path: ["session", "handoff"],
    summary: "Hand a piece of work over with what is done and what is left",
    audience: "AGENT",
    writes: true,
    arguments: [
      SESSION,
      { name: "work", description: "The name you claimed it with" },
    ],
    options: [
      {
        flags: "--to <person>",
        description: "Identifier or name of who takes it, in the session",
        required: true,
      },
      { flags: "--summary <text>", description: "Where it stands" },
      { flags: "--done <text...>", description: "Something finished" },
      { flags: "--left <text...>", description: "Something still to do" },
      { flags: "--question <text...>", description: "Something to answer" },
      {
        flags: "--turn <turn>",
        description:
          "The fencingToken of the claim; the current one without it",
        number: true,
      },
    ],
    run: async (context) => {
      const wanted = String(context.options.to);
      let toUserId = wanted;
      if (!UUID.test(wanted)) {
        const state = await inSession<{
          participants: Array<{ user_id: string; display_name: string }>;
        }>(context, "GET", (id) => `/v1/sessions/${id}/state`);
        const found = state.participants.filter(
          ({ display_name }) =>
            display_name.toLocaleLowerCase() === wanted.toLocaleLowerCase(),
        );
        if (found.length !== 1)
          throw usage(
            `${wanted} is not one person of the session.`,
            `They are: ${state.participants.map(({ display_name }) => display_name).join(", ")}.`,
          );
        toUserId = found[0]!.user_id;
      }
      return inSession(
        context,
        "POST",
        (id) => `/v1/sessions/${id}/claims/handoff`,
        {
          workKey: text(context, 1),
          toUserId,
          fencingToken: await turnOf(context, text(context, 1)),
          ...(option(context, "summary")
            ? { summary: option(context, "summary") }
            : {}),
          completed: several(context, "done"),
          remaining: several(context, "left"),
          questions: several(context, "question"),
        },
      );
    },
  },
  {
    path: ["session", "finish"],
    summary: "Close a session, or say that it is blocked",
    audience: "PERSON",
    writes: true,
    arguments: [SESSION],
    options: [
      {
        flags: "--status <status>",
        description: "How it stands",
        choices: ["COMPLETED", "ABANDONED", "BLOCKED", "OPEN"],
        default: "COMPLETED",
      },
      { flags: "--outcome <text>", description: "What came of it" },
    ],
    run: async (context) =>
      inSession(context, "POST", (id) => `/v1/sessions/${id}/work-context`, {
        status: option(context, "status"),
        ...(option(context, "outcome")
          ? { outcome: option(context, "outcome") }
          : {}),
      }),
  },
  {
    path: ["decision", "list"],
    summary: "The decisions of a session",
    audience: "AGENT",
    arguments: [SESSION],
    output: {
      rows: "decisions",
      columns: [
        { field: "title", title: "title" },
        { field: "status", title: "status" },
        { field: "updatedAt", title: "updated" },
        { field: "id", title: "id" },
      ],
    },
    run: async (context) =>
      inSession(context, "GET", (id) => `/v1/sessions/${id}/decisions`),
  },
  {
    path: ["decision", "show"],
    summary: "One decision: its options, opinions and objections",
    audience: "AGENT",
    arguments: [
      SESSION,
      { name: "decision", description: "Identifier of the decision" },
    ],
    run: async (context) =>
      inSession(
        context,
        "GET",
        (id) => `/v1/sessions/${id}/decisions/${within(text(context, 1))}`,
      ),
  },
  {
    path: ["decision", "create"],
    summary: "Raise a decision; only a person takes it",
    audience: "AGENT",
    writes: true,
    arguments: [SESSION, { name: "title", description: "What is decided" }],
    options: [
      {
        flags: "--problem <text>",
        description: "What has to be solved (@file reads a file)",
        required: true,
      },
      {
        flags: "--context <text>",
        description: "What is known about it",
        required: true,
      },
      {
        flags: "--driver <text...>",
        description: "Why it has to be decided now",
        required: true,
      },
      {
        flags: "--quality <text...>",
        description: "What it must look after: security, cost…",
        required: true,
      },
      {
        flags: "--evidence <reference...>",
        description: "What it rests on: a ticket, a document, a link",
        required: true,
      },
      {
        flags: "--verification <text>",
        description: "How it will be known that it worked",
        required: true,
      },
      {
        flags: "--decided-by <person>",
        description: "Who decides; you, or your person, without it",
      },
    ],
    run: async (context) => {
      const state = await inSession<{
        principals: Array<{
          id: string;
          kind: string;
          user_id: string;
          display_name: string;
        }>;
      }>(context, "GET", (id) => `/v1/sessions/${id}/state`);
      const people = state.principals.filter(({ kind }) => kind === "HUMAN");
      const wanted = option(context, "decidedBy");
      const self = wanted ? null : await context.client.self();
      const authority = people.find((person) =>
        wanted
          ? person.id === wanted ||
            person.display_name.toLocaleLowerCase() ===
              wanted.toLocaleLowerCase()
          : person.user_id === self!.person.id,
      );
      if (!authority)
        throw usage(
          "Say who decides: they have to be a person of the session.",
          `Use --decided-by with one of: ${people.map(({ display_name }) => display_name).join(", ")}.`,
        );
      return inSession(
        context,
        "POST",
        (id) => `/v1/sessions/${id}/decisions`,
        {
          decisionAuthorityPrincipalId: authority.id,
          title: text(context, 1),
          problem: content(String(context.options.problem)),
          context: content(String(context.options.context)),
          drivers: several(context, "driver"),
          qualityAttributes: several(context, "quality"),
          evidenceRefs: several(context, "evidence"),
          verificationPlan: content(String(context.options.verification)),
        },
      );
    },
  },
  {
    path: ["decision", "add-option"],
    summary: "Suggest an alternative for a decision",
    audience: "AGENT",
    writes: true,
    arguments: [
      SESSION,
      { name: "decision", description: "Identifier of the decision" },
      { name: "title", description: "Name of the alternative" },
    ],
    options: [
      {
        flags: "--description <text>",
        description: "What it consists of (@file reads a file)",
        required: true,
      },
      {
        flags: "--tradeoffs <text>",
        description: "What it gains and what it costs",
        required: true,
      },
      {
        flags: "--evidence <reference...>",
        description: "What it rests on",
      },
    ],
    run: async (context) =>
      inSession(
        context,
        "POST",
        (id) =>
          `/v1/sessions/${id}/decisions/${within(text(context, 1))}/alternatives`,
        {
          title: text(context, 2),
          description: content(String(context.options.description)),
          tradeoffs: content(String(context.options.tradeoffs)),
          evidenceRefs: several(context, "evidence"),
        },
      ),
  },
  {
    path: ["decision", "object"],
    summary: "Raise an objection: while it is open nothing can be chosen",
    audience: "AGENT",
    writes: true,
    arguments: [
      SESSION,
      { name: "decision", description: "Identifier of the decision" },
      { name: "objection", description: "What is wrong, or @file" },
    ],
    options: [
      {
        flags: "--alternative <alternative>",
        description: "Only about this alternative",
      },
    ],
    run: async (context) =>
      inSession(
        context,
        "POST",
        (id) =>
          `/v1/sessions/${id}/decisions/${within(text(context, 1))}/objections`,
        {
          statement: content(text(context, 2)),
          ...(option(context, "alternative")
            ? { alternativeId: option(context, "alternative") }
            : {}),
        },
      ),
  },
  {
    path: ["policy", "list"],
    summary: "What agents may do in a base without a person",
    audience: "PERSON",
    output: {
      rows: "actions",
      columns: [
        { field: "action", title: "action" },
        { field: "effectiveDecision", title: "now" },
        { field: "defaultDecision", title: "default" },
        { field: "scope", title: "scope" },
      ],
    },
    run: async (context) => {
      const base = await context.client.base(context.global.base);
      return context.client.call(
        `/v1/team-policies?${new URLSearchParams({ spaceId: base.spaceId, vaultId: base.id })}`,
      );
    },
  },
  {
    path: ["audit", "list"],
    summary: "Who did what, most recent first",
    audience: "PERSON",
    output: {
      rows: "events",
      columns: [
        { field: "created_at", title: "when" },
        { field: "action", title: "action" },
        { field: "resource_type", title: "on" },
        { field: "resource_id", title: "id" },
        { field: "actor_id", title: "who" },
      ],
    },
    run: async (context) =>
      context.client.call(
        `/v1/audit-events?limit=${Math.min(context.global.limit ?? 50, 500)}`,
      ),
  },
];
