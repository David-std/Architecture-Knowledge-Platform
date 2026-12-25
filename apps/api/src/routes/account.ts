import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  changeOwnPassword,
  clearSignInFailures,
  closeOtherSessions,
  findSignInAccount,
  hashPassword,
  normalizeAccountEmail,
  passwordPolicyViolations,
  readOwnAccount,
  recordSignInFailure,
  renameOwnAccount,
  signInRetryAfterSeconds,
  signInSubjectHash,
  verifyPassword,
  type Postgres,
} from "@akp/postgres";
import { actorOf, audit, type Actor } from "../auth.js";

const NameInput = z
  .object({ displayName: z.string().trim().min(1).max(200) })
  .strict();
const PasswordInput = z
  .object({
    currentPassword: z.string().min(1).max(1024),
    newPassword: z.string().min(1).max(1024),
  })
  .strict();

/** What a person sees and changes of their own account. */
export function registerAccountRoutes(app: FastifyInstance, db: Postgres) {
  /**
   * Only the person at the console: a token, theirs or of an agent, neither
   * reads where they are signed in nor changes how they sign in.
   */
  async function atConsole(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<(Actor & { sessionId: string }) | null> {
    const actor = actorOf(request);
    if (
      actor?.principalKind === "HUMAN" &&
      actor.authenticationKind === "WEB_SESSION" &&
      actor.sessionId
    )
      return { ...actor, sessionId: actor.sessionId };
    await reply.code(403).send({ code: "WEB_SESSION_REQUIRED" });
    return null;
  }

  app.get("/v1/account", async (request, reply) => {
    const actor = await atConsole(request, reply);
    if (!actor) return;
    return {
      account: await readOwnAccount(db, {
        userId: actor.id,
        sessionId: actor.sessionId,
      }),
    };
  });

  app.patch("/v1/account", async (request, reply) => {
    const actor = await atConsole(request, reply);
    if (!actor) return;
    const input = NameInput.safeParse(request.body);
    if (!input.success)
      return reply
        .code(400)
        .send({ code: "INVALID_REQUEST", issues: input.error.issues });
    await renameOwnAccount(db, { userId: actor.id, ...input.data });
    await audit(db, request, "account.rename", "user", actor.id);
    return input.data;
  });

  app.post("/v1/account/password", async (request, reply) => {
    const actor = await atConsole(request, reply);
    if (!actor) return;
    // Never the issues: they could repeat what was typed.
    const input = PasswordInput.safeParse(request.body);
    if (!input.success)
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    const { currentPassword, newPassword } = input.data;
    // Someone at an open session guesses under the same lock as at sign-in.
    const subjectHash = signInSubjectHash(
      "ACCOUNT",
      normalizeAccountEmail(actor.email),
    );
    const retryAfter = await signInRetryAfterSeconds(db, [
      { scope: "ACCOUNT", subjectHash },
    ]);
    if (retryAfter > 0)
      return reply
        .code(429)
        .header("retry-after", String(retryAfter))
        .send({ code: "SIGN_IN_THROTTLED", retryAfterSeconds: retryAfter });
    const account = await findSignInAccount(db, actor.email);
    if (account?.id !== actor.id || !account.passwordHash)
      return reply.code(409).send({ code: "NO_LOCAL_PASSWORD" });
    if (!(await verifyPassword(currentPassword, account.passwordHash))) {
      await recordSignInFailure(db, "ACCOUNT", subjectHash);
      await audit(db, request, "account.password.refused", "user", actor.id);
      return reply.code(403).send({ code: "CURRENT_PASSWORD_WRONG" });
    }
    const violations = passwordPolicyViolations(newPassword, {
      email: actor.email,
    });
    if (violations.length)
      return reply
        .code(422)
        .send({ code: "PASSWORD_NOT_ACCEPTED", violations });
    const closedSessions = await changeOwnPassword(db, {
      userId: actor.id,
      sessionId: actor.sessionId,
      checkedHash: account.passwordHash,
      passwordHash: await hashPassword(newPassword),
    });
    if (closedSessions === null)
      return reply.code(409).send({ code: "PASSWORD_CHANGED_MEANWHILE" });
    await clearSignInFailures(db, "ACCOUNT", subjectHash);
    await audit(db, request, "account.password", "user", actor.id, {
      closedSessions,
    });
    return { closedSessions };
  });

  app.post("/v1/account/sessions/close-others", async (request, reply) => {
    const actor = await atConsole(request, reply);
    if (!actor) return;
    const closedSessions = await closeOtherSessions(db, {
      userId: actor.id,
      sessionId: actor.sessionId,
    });
    await audit(db, request, "account.sessions.close", "user", actor.id, {
      closedSessions,
    });
    return { closedSessions };
  });
}
