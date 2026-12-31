import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  ORGANIZATION_ROLES,
  OrganizationError,
  SPACE_MEMBER_ROLES,
  acceptInvitationSignedIn,
  acceptInvitationWithNewAccount,
  changeBase,
  createInvitation,
  createOwnAccount,
  createOrganization,
  createSpace,
  baseNameTaken,
  createPasswordLink,
  readPasswordLink,
  setLocalAccountPassword,
  takePasswordLink,
  freeVaultKey,
  hashPassword,
  listInvitations,
  listOrganizationMembers,
  listOrganizations,
  organizationRole,
  passwordPolicyViolations,
  previewInvitation,
  readBaseSpace,
  readInvitationSpace,
  readSpaceOrganization,
  refreshWebSessionScopes,
  registerVault,
  removeOrganizationMember,
  removeSpaceMember,
  renameOrganization,
  renameSpace,
  revokeInvitation,
  setOrganizationRole,
  setSpaceMemberRole,
  type OrganizationRole,
  type Postgres,
} from "@akp/postgres";
import {
  actorOf,
  audit,
  auditInOrganization,
  hasUnrestrictedPathAccess,
  membershipScopesForUser,
  unrestrictedSpaceIdsForPermission,
  type Actor,
} from "../auth.js";

const Name = z.string().trim().min(1).max(200);
const Slug = z.string().regex(/^[a-z0-9][a-z0-9-]{1,47}$/u);
const Visibility = z.enum(["PRIVATE", "TEAM", "CENTRAL"]);
const SpaceRole = z.enum(SPACE_MEMBER_ROLES);
const Uuid = z.string().guid();

const OrganizationInput = z
  .object({ name: Name, slug: Slug.optional() })
  .strict();
const SpaceInput = z
  .object({
    name: Name,
    slug: Slug.optional(),
    visibility: Visibility.default("TEAM"),
  })
  .strict();
const BaseInput = z
  .object({
    name: Name,
    key: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{1,62}$/u)
      .optional(),
    visibility: Visibility.default("TEAM"),
  })
  .strict();
const InvitationInput = z
  .object({
    spaceId: Uuid,
    email: z.string().trim().min(3).max(320),
    role: SpaceRole.default("CONTRIBUTOR"),
    bases: z
      .array(z.object({ vaultId: Uuid, role: SpaceRole }).strict())
      .max(50)
      .default([]),
    expiresInDays: z.number().int().min(1).max(30).default(7),
  })
  .strict();
const Token = z
  .object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) })
  .strict();
const NewAccount = Token.extend({
  displayName: Name,
  password: z.string().min(1).max(1024),
}).strict();

const OwnAccount = z
  .object({
    email: z.string().trim().min(3).max(320),
    displayName: Name,
    password: z.string().min(1).max(1024),
    /** Names their organization and its first base. */
    team: Name,
  })
  .strict();

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/**
 * Who may start an organization on this node: owners of an organization, so
 * that being invited somewhere does not allow it; or, if the operator says
 * so, anyone with an account.
 */
function anyoneMayCreateOrganizations(): boolean {
  return (
    process.env.AKP_ORGANIZATION_CREATION?.trim() === "anyone" || signUpIsOpen()
  );
}

/**
 * Whether anyone who reaches this node may make an account on their own. The
 * operator turns it on. Never beside the sign-in of a company: e-mails are not
 * checked here, and someone could take the one of a person who comes later.
 */
export function signUpIsOpen(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AKP_SIGN_UP?.trim() === "open" && !env.AKP_OIDC_ISSUER?.trim();
}

export function registerOrganizationRoutes(
  app: FastifyInstance,
  db: Postgres,
): void {
  /** The person behind the request; agents and services have no part here. */
  async function person(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<Actor | null> {
    const actor = actorOf(request);
    if (actor?.principalKind === "HUMAN") return actor;
    await reply.code(403).send({ code: "PERSON_REQUIRED" });
    return null;
  }

  function invalid(reply: FastifyReply, error: z.ZodError) {
    return reply
      .code(400)
      .send({ code: "INVALID_REQUEST", issues: error.issues });
  }

  /** An organization someone does not belong to is not there for them. */
  async function roleIn(
    request: FastifyRequest<{ Params: { organizationId: string } }>,
    reply: FastifyReply,
    allowed: readonly OrganizationRole[],
  ): Promise<{ actor: Actor; role: OrganizationRole } | null> {
    const actor = await person(request, reply);
    if (!actor) return null;
    const { organizationId } = request.params;
    const role = Uuid.safeParse(organizationId).success
      ? await organizationRole(db.pool, { organizationId, userId: actor.id })
      : null;
    if (!role) {
      await reply.code(404).send({ code: "ORGANIZATION_NOT_FOUND" });
      return null;
    }
    if (!allowed.includes(role)) {
      await reply.code(403).send({ code: "ORGANIZATION_ROLE_REQUIRED" });
      return null;
    }
    return { actor, role };
  }

  /** A base with no folder to import: its knowledge is written in AKP. */
  const emptyBase = (base: {
    name: string;
    key: string;
    spaceId: string;
    visibility: z.infer<typeof Visibility>;
    ownerUserId: string;
  }) =>
    registerVault(
      db,
      {
        vaultKey: base.key,
        name: base.name,
        spaceId: base.spaceId,
        gitRepository: null,
        defaultBranch: "main",
        localPath: `managed:${base.key}`,
        contentRoots: ["."],
        sourceRoots: [],
        schemaProfile: {},
        evalPack: {
          name: "generic",
          version: "1",
          enabled: true,
          criticalCases: [],
        },
        retrievalConfig: {},
        permissions: {},
        visibility: base.visibility,
        enabled: true,
      },
      { ownerUserId: base.ownerUserId },
    );

  /** The person administers the whole of a space, not only a folder of it. */
  async function spaceAdministrator(
    request: FastifyRequest,
    reply: FastifyReply,
    spaceId: string,
  ): Promise<Actor | null> {
    const actor = await person(request, reply);
    if (!actor) return null;
    if (
      !Uuid.safeParse(spaceId).success ||
      !hasUnrestrictedPathAccess(actor, spaceId, "admin")
    ) {
      await reply.code(404).send({ code: "SPACE_NOT_FOUND" });
      return null;
    }
    return actor;
  }

  function refused(reply: FastifyReply, error: unknown) {
    if (error instanceof OrganizationError)
      return reply.code(error.statusCode).send({ code: error.code });
    throw error;
  }

  /** A session records its spaces at sign-in; it learns of a new one here. */
  async function refreshSession(actor: Actor): Promise<void> {
    if (!actor.sessionId) return;
    await refreshWebSessionScopes(db, {
      sessionId: actor.sessionId,
      scopesJson: JSON.stringify(await membershipScopesForUser(db, actor.id)),
    });
  }

  app.get("/v1/organizations", async (request, reply) => {
    const actor = await person(request, reply);
    if (!actor) return;
    const organizations = await listOrganizations(db, actor.id);
    // A credential limited to some spaces does not list the others.
    const reachable = new Set(actor.spaceIds);
    const visible = organizations.map((organization) => ({
      ...organization,
      spaces:
        actor.authenticationKind === "WEB_SESSION"
          ? organization.spaces
          : organization.spaces.filter((space) => reachable.has(space.id)),
    }));
    return {
      organizations: visible,
      mayCreate:
        anyoneMayCreateOrganizations() ||
        organizations.some(({ role }) => role === "OWNER"),
    };
  });

  app.post("/v1/organizations", async (request, reply) => {
    const actor = await person(request, reply);
    if (!actor) return;
    const input = OrganizationInput.safeParse(request.body);
    if (!input.success) return invalid(reply, input.error);
    if (
      !anyoneMayCreateOrganizations() &&
      !(await listOrganizations(db, actor.id)).some(
        ({ role }) => role === "OWNER",
      )
    )
      return reply.code(403).send({ code: "ORGANIZATION_CREATION_DENIED" });
    try {
      const organization = await createOrganization(db, {
        ...input.data,
        ownerUserId: actor.id,
      });
      await auditInOrganization(
        db,
        request,
        organization.id,
        "organization.create",
        "organization",
        organization.id,
        { name: organization.name },
      );
      return await reply.code(201).send({ organization });
    } catch (error) {
      return refused(reply, error);
    }
  });

  app.patch<{ Params: { organizationId: string } }>(
    "/v1/organizations/:organizationId",
    async (request, reply) => {
      const allowed = await roleIn(request, reply, ["OWNER", "ADMIN"]);
      if (!allowed) return;
      const input = z.object({ name: Name }).strict().safeParse(request.body);
      if (!input.success) return invalid(reply, input.error);
      const { organizationId } = request.params;
      await renameOrganization(db, { organizationId, name: input.data.name });
      await auditInOrganization(
        db,
        request,
        organizationId,
        "organization.rename",
        "organization",
        organizationId,
        { name: input.data.name },
      );
      return { id: organizationId, name: input.data.name };
    },
  );

  app.get<{ Params: { organizationId: string } }>(
    "/v1/organizations/:organizationId/members",
    async (request, reply) => {
      const allowed = await roleIn(request, reply, ["OWNER", "ADMIN"]);
      if (!allowed) return;
      return {
        members: await listOrganizationMembers(
          db,
          request.params.organizationId,
        ),
      };
    },
  );

  app.put<{ Params: { organizationId: string; userId: string } }>(
    "/v1/organizations/:organizationId/members/:userId",
    async (request, reply) => {
      // Only an owner decides who runs the organization.
      const allowed = await roleIn(request, reply, ["OWNER"]);
      if (!allowed) return;
      const input = z
        .object({ role: z.enum(ORGANIZATION_ROLES) })
        .strict()
        .safeParse(request.body);
      if (!input.success) return invalid(reply, input.error);
      const { organizationId, userId } = request.params;
      if (!Uuid.safeParse(userId).success)
        return reply.code(404).send({ code: "ORGANIZATION_MEMBER_NOT_FOUND" });
      try {
        await setOrganizationRole(db, {
          organizationId,
          userId,
          role: input.data.role,
        });
      } catch (error) {
        return refused(reply, error);
      }
      await auditInOrganization(
        db,
        request,
        organizationId,
        "organization.member.role",
        "user",
        userId,
        { role: input.data.role },
      );
      return { userId, role: input.data.role };
    },
  );

  // For a person who forgot their password. It is shown once.
  app.post<{ Params: { organizationId: string; userId: string } }>(
    "/v1/organizations/:organizationId/members/:userId/password-link",
    async (request, reply) => {
      const allowed = await roleIn(request, reply, ["OWNER"]);
      if (!allowed) return;
      const { organizationId, userId } = request.params;
      if (!Uuid.safeParse(userId).success)
        return reply.code(404).send({ code: "ORGANIZATION_MEMBER_NOT_FOUND" });
      const token = randomBytes(32).toString("base64url");
      try {
        const { expiresAt } = await createPasswordLink(db, {
          userId,
          organizationId,
          createdBy: allowed.actor.id,
          tokenHash: sha256(token),
        });
        await auditInOrganization(
          db,
          request,
          organizationId,
          "account.password_link.create",
          "user",
          userId,
          {},
        );
        return await reply
          .code(201)
          .header("cache-control", "no-store")
          .send({ token, expiresAt });
      } catch (error) {
        return refused(reply, error);
      }
    },
  );

  app.post("/v1/auth/password-link/preview", async (request, reply) => {
    const input = Token.safeParse(request.body);
    if (!input.success)
      return reply.code(404).send({ code: "PASSWORD_LINK_NOT_VALID" });
    try {
      return await readPasswordLink(db, sha256(input.data.token));
    } catch (error) {
      return refused(reply, error);
    }
  });

  app.post("/v1/auth/password-link", async (request, reply) => {
    const input = Token.extend({ password: z.string().min(1).max(1024) })
      .strict()
      .safeParse(request.body);
    if (!input.success) return invalid(reply, input.error);
    const tokenHash = sha256(input.data.token);
    try {
      // Checked first: hashing a password is work only a real link may ask for.
      const { email } = await readPasswordLink(db, tokenHash);
      const violations = passwordPolicyViolations(input.data.password, {
        email,
      });
      if (violations.length)
        return await reply
          .code(422)
          .send({ code: "PASSWORD_NOT_ACCEPTED", violations });
      const passwordHash = await hashPassword(input.data.password);
      const taken = await takePasswordLink(db, tokenHash);
      // It also ends every session there was, and forgets the failed attempts.
      await setLocalAccountPassword(db, { email: taken.email, passwordHash });
      await auditInOrganization(
        db,
        request,
        taken.organizationId,
        "account.password_link.use",
        "user",
        taken.userId,
        {},
        taken.userId,
      );
      return { email: taken.email };
    } catch (error) {
      return refused(reply, error);
    }
  });

  app.delete<{ Params: { organizationId: string; userId: string } }>(
    "/v1/organizations/:organizationId/members/:userId",
    async (request, reply) => {
      const allowed = await roleIn(request, reply, ORGANIZATION_ROLES);
      if (!allowed) return;
      const { organizationId, userId } = request.params;
      const target = Uuid.safeParse(userId).success
        ? await organizationRole(db.pool, { organizationId, userId })
        : null;
      // Anyone may leave; removing someone else takes a role above theirs.
      const mayRemove =
        userId === allowed.actor.id ||
        allowed.role === "OWNER" ||
        (allowed.role === "ADMIN" && target === "MEMBER");
      if (!mayRemove)
        return reply.code(403).send({ code: "ORGANIZATION_ROLE_REQUIRED" });
      try {
        const removed = await removeOrganizationMember(db, {
          organizationId,
          userId,
        });
        await auditInOrganization(
          db,
          request,
          organizationId,
          "organization.member.remove",
          "user",
          userId,
          { revokedAgentIds: removed.revokedAgentIds },
        );
        return { userId, removed: true, ...removed };
      } catch (error) {
        return refused(reply, error);
      }
    },
  );

  app.post<{ Params: { organizationId: string } }>(
    "/v1/organizations/:organizationId/spaces",
    async (request, reply) => {
      const allowed = await roleIn(request, reply, ["OWNER", "ADMIN"]);
      if (!allowed) return;
      const input = SpaceInput.safeParse(request.body);
      if (!input.success) return invalid(reply, input.error);
      const { organizationId } = request.params;
      try {
        const space = await createSpace(db, {
          ...input.data,
          organizationId,
          ownerUserId: allowed.actor.id,
        });
        await refreshSession(allowed.actor);
        await audit(
          db,
          request,
          "space.create",
          "space",
          space.id,
          { name: space.name },
          space.id,
        );
        return await reply.code(201).send({
          space,
          // A credential keeps the spaces it was made with.
          ...(allowed.actor.authenticationKind === "WEB_SESSION"
            ? {}
            : { next: "Sign in again to work in it: akp auth login" }),
        });
      } catch (error) {
        return refused(reply, error);
      }
    },
  );

  app.patch<{ Params: { spaceId: string } }>(
    "/v1/spaces/:spaceId",
    async (request, reply) => {
      const { spaceId } = request.params;
      const actor = await spaceAdministrator(request, reply, spaceId);
      if (!actor) return;
      const input = z.object({ name: Name }).strict().safeParse(request.body);
      if (!input.success) return invalid(reply, input.error);
      const { name } = input.data;
      await renameSpace(db, { spaceId, name });
      await audit(
        db,
        request,
        "space.rename",
        "space",
        spaceId,
        { name },
        spaceId,
      );
      return { id: spaceId, name };
    },
  );

  app.patch<{ Params: { vaultId: string } }>(
    "/v1/vaults/:vaultId",
    async (request, reply) => {
      const { vaultId } = request.params;
      const spaceId = Uuid.safeParse(vaultId).success
        ? await readBaseSpace(db, vaultId)
        : null;
      const actor = await person(request, reply);
      if (!actor) return;
      if (!spaceId || !hasUnrestrictedPathAccess(actor, spaceId, "admin"))
        return reply.code(404).send({ code: "VAULT_NOT_FOUND" });
      const input = z
        .object({
          name: Name.optional(),
          visibility: Visibility.optional(),
          archived: z.boolean().optional(),
        })
        .strict()
        .refine((change) => Object.keys(change).length > 0)
        .safeParse(request.body);
      if (!input.success) return invalid(reply, input.error);
      try {
        const base = await changeBase(db, {
          vaultId,
          ...input.data,
          changedBy: actor.id,
        });
        await audit(
          db,
          request,
          "vault.update",
          "vault",
          vaultId,
          { vaultId, ...input.data, revokedAgents: base.revokedAgents },
          spaceId,
        );
        return { base };
      } catch (error) {
        return refused(reply, error);
      }
    },
  );

  app.post<{ Params: { spaceId: string } }>(
    "/v1/spaces/:spaceId/bases",
    async (request, reply) => {
      const { spaceId } = request.params;
      const actor = await spaceAdministrator(request, reply, spaceId);
      if (!actor) return;
      const input = BaseInput.safeParse(request.body);
      if (!input.success) return invalid(reply, input.error);
      try {
        // Two with one name cannot be told apart where a base is chosen.
        if (await baseNameTaken(db, spaceId, input.data.name))
          return await reply.code(409).send({ code: "VAULT_NAME_TAKEN" });
        const vaultKey =
          input.data.key ?? (await freeVaultKey(db, input.data.name));
        // The key names one base in the whole node; registering again would
        // change the one that has it.
        if ((await freeVaultKey(db, vaultKey)) !== vaultKey)
          return await reply.code(409).send({ code: "VAULT_KEY_CONFLICT" });
        const vault = await emptyBase({
          ...input.data,
          key: vaultKey,
          spaceId,
          ownerUserId: actor.id,
        });
        await audit(
          db,
          request,
          "vault.register",
          "vault",
          vault.id,
          { vaultId: vault.id, vaultKey },
          spaceId,
        );
        return await reply.code(201).send({
          base: {
            id: vault.id,
            key: vault.vault_key,
            name: vault.name,
            spaceId,
            visibility: vault.visibility,
          },
        });
      } catch (error) {
        return refused(reply, error);
      }
    },
  );

  app.put<{ Params: { spaceId: string; userId: string } }>(
    "/v1/spaces/:spaceId/members/:userId",
    async (request, reply) => {
      const { spaceId, userId } = request.params;
      const actor = await spaceAdministrator(request, reply, spaceId);
      if (!actor) return;
      const input = z
        .object({ role: SpaceRole })
        .strict()
        .safeParse(request.body);
      if (!input.success) return invalid(reply, input.error);
      // An administrator cannot lock themselves out of their own space.
      if (userId === actor.id)
        return reply
          .code(409)
          .send({ code: "SPACE_MEMBER_SELF_CHANGE_DENIED" });
      try {
        const changed = await setSpaceMemberRole(db, {
          spaceId,
          userId,
          role: input.data.role,
        });
        await audit(
          db,
          request,
          "space.member.role",
          "user",
          userId,
          { role: input.data.role, ...changed },
          spaceId,
        );
        return { userId, role: input.data.role, ...changed };
      } catch (error) {
        return refused(reply, error);
      }
    },
  );

  app.delete<{ Params: { spaceId: string; userId: string } }>(
    "/v1/spaces/:spaceId/members/:userId",
    async (request, reply) => {
      const { spaceId, userId } = request.params;
      const actor = await spaceAdministrator(request, reply, spaceId);
      if (!actor) return;
      if (userId === actor.id)
        return reply
          .code(409)
          .send({ code: "SPACE_MEMBER_SELF_CHANGE_DENIED" });
      try {
        const removed = await removeSpaceMember(db, { spaceId, userId });
        await audit(
          db,
          request,
          "space.member.remove",
          "user",
          userId,
          { ...removed },
          spaceId,
        );
        return { userId, removed: true, ...removed };
      } catch (error) {
        return refused(reply, error);
      }
    },
  );

  app.get("/v1/invitations", async (request, reply) => {
    const actor = await person(request, reply);
    if (!actor) return;
    return {
      invitations: await listInvitations(
        db,
        unrestrictedSpaceIdsForPermission(actor, "admin"),
      ),
    };
  });

  app.post("/v1/invitations", async (request, reply) => {
    const input = InvitationInput.safeParse(request.body);
    if (!input.success) return invalid(reply, input.error);
    const { spaceId } = input.data;
    const actor = await spaceAdministrator(request, reply, spaceId);
    if (!actor) return;
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(
      Date.now() + input.data.expiresInDays * 86_400_000,
    );
    try {
      const invitation = await createInvitation(db, {
        spaceId,
        email: input.data.email,
        role: input.data.role,
        grants: input.data.bases,
        tokenHash: sha256(token),
        createdByUserId: actor.id,
        expiresAt,
      });
      await audit(
        db,
        request,
        "invitation.create",
        "invitation",
        invitation.id,
        { role: input.data.role, bases: input.data.bases.length },
        spaceId,
      );
      // The only time the link can be read: AKP keeps its hash.
      return await reply.code(201).send({
        invitation: {
          id: invitation.id,
          expiresAt: expiresAt.toISOString(),
        },
        token,
      });
    } catch (error) {
      return refused(reply, error);
    }
  });

  app.delete<{ Params: { invitationId: string } }>(
    "/v1/invitations/:invitationId",
    async (request, reply) => {
      const { invitationId } = request.params;
      const spaceId = Uuid.safeParse(invitationId).success
        ? await readInvitationSpace(db, invitationId)
        : null;
      const actor = await person(request, reply);
      if (!actor) return;
      if (!spaceId || !hasUnrestrictedPathAccess(actor, spaceId, "admin"))
        return reply.code(404).send({ code: "INVITATION_NOT_FOUND" });
      if (!(await revokeInvitation(db, invitationId)))
        return reply.code(409).send({ code: "INVITATION_NOT_OPEN" });
      await audit(
        db,
        request,
        "invitation.revoke",
        "invitation",
        invitationId,
        {},
        spaceId,
      );
      return { id: invitationId, revoked: true };
    },
  );

  // The next two answer to whoever holds the link, before they have an
  // account: see PUBLIC_SIGN_IN_ROUTES. The token travels in the body, so
  // that it is not written in the logs.
  app.post("/v1/invitations/preview", async (request, reply) => {
    const input = Token.safeParse(request.body);
    if (!input.success)
      return reply.code(404).send({ code: "INVITATION_NOT_VALID" });
    try {
      return await previewInvitation(db, sha256(input.data.token));
    } catch (error) {
      return refused(reply, error);
    }
  });

  app.post("/v1/invitations/accept", async (request, reply) => {
    const input = NewAccount.safeParse(request.body);
    if (!input.success) return invalid(reply, input.error);
    const tokenHash = sha256(input.data.token);
    try {
      // Checked first: hashing a password is work only a real link may ask for.
      const preview = await previewInvitation(db, tokenHash);
      if (preview.accountExists)
        return await reply
          .code(409)
          .send({ code: "INVITATION_SIGN_IN_REQUIRED" });
      const violations = passwordPolicyViolations(input.data.password, {
        email: preview.email,
      });
      if (violations.length)
        return await reply
          .code(422)
          .send({ code: "PASSWORD_NOT_ACCEPTED", violations });
      const accepted = await acceptInvitationWithNewAccount(db, {
        tokenHash,
        displayName: input.data.displayName,
        passwordHash: await hashPassword(input.data.password),
      });
      await auditInOrganization(
        db,
        request,
        accepted.organizationId,
        "invitation.accept",
        "invitation",
        accepted.invitationId,
        { spaceId: accepted.spaceId },
        accepted.userId,
      );
      return await reply.code(201).send({
        email: accepted.email,
        organizationId: accepted.organizationId,
        spaceId: accepted.spaceId,
      });
    } catch (error) {
      return refused(reply, error);
    }
  });

  // Asked for once the plugin that counts is there.
  let signUps: ReturnType<FastifyInstance["createRateLimit"]> | undefined;
  // Someone who comes on their own: their account and a place to start, with
  // nobody else in it. Few per address, since each one hashes a password.
  app.post("/v1/auth/sign-up", async (request, reply) => {
    if (!signUpIsOpen())
      return reply.code(403).send({ code: "SIGN_UP_CLOSED" });
    signUps ??= app.createRateLimit({ max: 10, timeWindow: "1 hour" });
    const attempts = await signUps(request);
    if (!attempts.isAllowed && attempts.isExceeded)
      return reply
        .code(429)
        .header("retry-after", attempts.ttlInSeconds)
        .send({ code: "TOO_MANY_ACCOUNTS" });
    const input = OwnAccount.safeParse(request.body);
    if (!input.success) return invalid(reply, input.error);
    const { email, displayName, password, team } = input.data;
    const violations = passwordPolicyViolations(password, { email });
    if (violations.length)
      return reply
        .code(422)
        .send({ code: "PASSWORD_NOT_ACCEPTED", violations });
    try {
      const account = await createOwnAccount(db, {
        email,
        displayName,
        passwordHash: await hashPassword(password),
      });
      const organization = await createOrganization(db, {
        name: team,
        ownerUserId: account.id,
      });
      const space = await createSpace(db, {
        organizationId: organization.id,
        name: "General",
        visibility: "TEAM",
        ownerUserId: account.id,
      });
      const base = await emptyBase({
        name: team,
        key: await freeVaultKey(db, team),
        spaceId: space.id,
        visibility: "TEAM",
        ownerUserId: account.id,
      });
      await auditInOrganization(
        db,
        request,
        organization.id,
        "account.create",
        "user",
        account.id,
        { spaceId: space.id, vaultId: base.id },
        account.id,
      );
      return await reply.code(201).send({
        email: account.email,
        organizationId: organization.id,
        spaceId: space.id,
        vaultId: base.id,
      });
    } catch (error) {
      return refused(reply, error);
    }
  });

  app.post("/v1/invitations/accept-signed-in", async (request, reply) => {
    const actor = await person(request, reply);
    if (!actor) return;
    // Only someone at the console accepts; a token never widens itself.
    if (actor.authenticationKind !== "WEB_SESSION")
      return reply.code(403).send({ code: "WEB_SESSION_REQUIRED" });
    const input = Token.safeParse(request.body);
    if (!input.success)
      return reply.code(404).send({ code: "INVITATION_NOT_VALID" });
    try {
      const accepted = await acceptInvitationSignedIn(db, {
        tokenHash: sha256(input.data.token),
        userId: actor.id,
        email: actor.email,
      });
      await refreshSession(actor);
      await auditInOrganization(
        db,
        request,
        accepted.organizationId,
        "invitation.accept",
        "invitation",
        accepted.invitationId,
        { spaceId: accepted.spaceId },
      );
      const organization = await readSpaceOrganization(db, accepted.spaceId);
      return {
        organizationId: accepted.organizationId,
        organization: organization?.name ?? null,
        spaceId: accepted.spaceId,
      };
    } catch (error) {
      return refused(reply, error);
    }
  });
}
