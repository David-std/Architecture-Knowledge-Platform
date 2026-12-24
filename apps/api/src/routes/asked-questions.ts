import { randomUUID } from "node:crypto";
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  onSendHookHandler,
  preHandlerAsyncHookHandler,
} from "fastify";
import { z } from "zod";
import {
  deleteQuestion,
  finishQuestion,
  keepSearch,
  keepQuestionAlive,
  listQuestions,
  readQuestion,
  startQuestion,
  type AskedQuestionRecord,
  type Postgres,
} from "@akp/postgres";
import { actorOf, requirePermission, requirePrincipalAction } from "../auth.js";
import {
  forwardedCredentials,
  isFromInside,
} from "../forwarded-credentials.js";
import { AnswerRequest } from "./answer.js";
import { authorizedVaultIds } from "./knowledge.js";

const ALIVE_EVERY_MS = 20_000;
const Id = z.string().guid();

interface Cited {
  passages?: Array<{ documentId?: string }>;
  claims?: Array<{ citation?: { documentId?: string } }>;
  evidence?: Array<{ documentId?: string }>;
}

/**
 * Keeps every question and its answer, whoever asks and whether or not they
 * are still there when it is ready. The same `questionId` again brings the
 * answer that was written instead of writing another.
 */
export function keepAnswers(
  app: FastifyInstance,
  db: Postgres,
): { preHandler: preHandlerAsyncHookHandler; onSend: onSendHookHandler } {
  const running = new WeakMap<
    FastifyRequest,
    { id: string; timer: NodeJS.Timeout }
  >();
  return {
    async preHandler(request, reply) {
      const actor = actorOf(request);
      const parsed = AnswerRequest.safeParse(request.body);
      if (!actor?.principalId || !parsed.success) return;
      const { questionId, ...asked } = parsed.data;
      const id = questionId ?? randomUUID();
      const owner = { id, principalId: actor.principalId };
      const isSame = (known: AskedQuestionRecord) =>
        JSON.stringify(sorted(known.request)) === JSON.stringify(sorted(asked));
      // Nothing is searched again while its assistant has not answered. Once
      // a minute it is, in case the base has another writer now.
      const before = questionId ? await readQuestion(db, owner) : null;
      if (before?.stillWaiting && isSame(before))
        return reply.code(202).send(before.response);
      const started = await startQuestion(db, {
        id,
        principalId: actor.principalId,
        spaceId: asked.spaceId,
        vaultId:
          asked.vaultId ??
          (asked.vaultIds.length === 1 ? asked.vaultIds[0]! : null),
        question: asked.query,
        request: asked,
      });
      if (!started) {
        const known = await readQuestion(db, owner);
        if (!known || !isSame(known))
          return reply.code(409).send({ code: "QUESTION_ID_TAKEN" });
        if (known.state === "RUNNING")
          return reply.code(202).send({ status: "RUNNING", questionId: id });
        if (!(await stillReadable(app, request, known)))
          return reply.code(403).send({ code: "ANSWER_NO_LONGER_READABLE" });
        return reply.code(known.httpStatus ?? 200).send(known.response);
      }
      const timer = setInterval(
        () => void keepQuestionAlive(db, id).catch(() => undefined),
        ALIVE_EVERY_MS,
      );
      timer.unref();
      running.set(request, { id, timer });
    },
    onSend(request, reply, payload, done) {
      const mine = running.get(request);
      if (!mine) return done(null, payload);
      running.delete(request);
      clearInterval(mine.timer);
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(String(payload)) as Record<string, unknown>;
      } catch {
        body = {};
      }
      const status = reply.statusCode;
      const response = status < 300 ? { ...body, questionId: mine.id } : body;
      finishQuestion(db, {
        id: mine.id,
        state: status === 200 ? "DONE" : status === 202 ? "WAITING" : "FAILED",
        httpStatus: status,
        response,
      })
        // An answer that could not be kept is still an answer.
        .catch((error: unknown) =>
          request.log.warn({ error }, "the answer was not kept"),
        )
        .finally(() => done(null, JSON.stringify(response)));
    },
  };
}

/** The same request, whatever order its fields came in. */
const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([, one]) => one !== undefined)
            .sort(([left], [right]) => (left < right ? -1 : 1))
            .map(([key, one]) => [key, sorted(one)]),
        )
      : value;

/** What was cited may be closed since to whoever asked: then all of it is. */
async function stillReadable(
  app: FastifyInstance,
  request: FastifyRequest,
  record: AskedQuestionRecord,
): Promise<boolean> {
  const {
    claims = [],
    evidence = [],
    passages = [],
  } = (record.response ?? {}) as Cited;
  const documents = new Set(
    [
      ...claims.map(({ citation }) => citation),
      ...evidence,
      ...passages,
    ].flatMap((one) => (one?.documentId ? [one.documentId] : [])),
  );
  const seen = await Promise.all(
    [...documents].map((id) =>
      app.inject({
        method: "GET",
        url: `/v1/documents/${encodeURIComponent(id)}`,
        headers: forwardedCredentials(request),
      }),
    ),
  );
  return seen.every(({ statusCode }) => statusCode === 200);
}

const FOUND = 10;
const EXCERPT = 400;

interface Hit {
  documentId: string;
  unitId?: string;
  title?: string;
  excerpt?: string;
  sourceLocation?: unknown;
  document?: { path?: string };
}

/**
 * Notes each search with the first passages it found, so that whoever needs
 * the same later, the person or an assistant, finds it done. The searches
 * the server makes on the way to an answer or an evaluation do not count.
 */
export const keepSearches =
  (db: Postgres): onSendHookHandler =>
  (request, reply, payload, done) => {
    done(null, payload);
    const actor = actorOf(request);
    const asked = (request.body ?? {}) as {
      query?: unknown;
      spaceId?: unknown;
      vaultId?: unknown;
      settingsTest?: unknown;
      asOf?: unknown;
    };
    if (
      reply.statusCode !== 200 ||
      !actor?.principalId ||
      isFromInside(request) ||
      asked.settingsTest ||
      asked.asOf ||
      typeof asked.query !== "string" ||
      typeof asked.spaceId !== "string" ||
      typeof asked.vaultId !== "string"
    )
      return;
    let found: { hits?: Hit[]; exploratoryHits?: Hit[] };
    try {
      found = JSON.parse(String(payload)) as typeof found;
    } catch {
      return;
    }
    const passage = (confirmed: boolean) => (hit: Hit) => ({
      documentId: hit.documentId,
      ...(hit.unitId ? { unitId: hit.unitId } : {}),
      title: hit.title ?? hit.document?.path ?? "",
      ...(hit.document?.path ? { path: hit.document.path } : {}),
      ...(hit.sourceLocation ? { place: hit.sourceLocation } : {}),
      excerpt: (hit.excerpt ?? "").slice(0, EXCERPT),
      confirmed,
    });
    const passages = [
      ...(found.hits ?? []).map(passage(true)),
      ...(found.exploratoryHits ?? []).map(passage(false)),
    ].slice(0, FOUND);
    if (!passages.length) return;
    keepSearch(db, {
      id: randomUUID(),
      principalId: actor.principalId,
      spaceId: asked.spaceId,
      vaultId: asked.vaultId,
      question: asked.query,
      response: { passages },
    }).catch((error: unknown) =>
      request.log.warn({ error }, "the search was not kept"),
    );
  };

export function registerAskedQuestionRoutes(
  app: FastifyInstance,
  db: Postgres,
): void {
  const read = {
    preHandler: [
      requirePermission("knowledge:read"),
      requirePrincipalAction("knowledge:read"),
    ],
  };
  type Route = { Params: { id: string } };

  async function own(request: FastifyRequest<Route>, reply: FastifyReply) {
    const actor = actorOf(request);
    const record =
      actor?.principalId && Id.safeParse(request.params.id).success
        ? await readQuestion(db, {
            id: request.params.id,
            principalId: actor.principalId,
          })
        : null;
    if (record) {
      const { vaultIds } = await authorizedVaultIds(
        db,
        actor,
        "knowledge:read",
        true,
      );
      if (!record.vaultId || vaultIds.includes(record.vaultId)) return record;
    }
    await reply.code(404).send({ code: "QUESTION_NOT_FOUND" });
    return null;
  }

  app.get<{ Querystring: { limit?: string; q?: string; by?: string } }>(
    "/v1/questions",
    read,
    async (request, reply) => {
      const actor = actorOf(request)!;
      const limit = z.coerce
        .number()
        .int()
        .min(1)
        .max(100)
        .default(30)
        .safeParse(request.query.limit);
      const by = z
        .enum(["PERSON", "AGENT"])
        .optional()
        .safeParse(request.query.by);
      if (!limit.success || !by.success)
        return reply.code(400).send({ code: "INVALID_REQUEST" });
      const { vaultIds } = await authorizedVaultIds(
        db,
        actor,
        "knowledge:read",
        true,
      );
      return {
        questions: actor.principalId
          ? await listQuestions(db, {
              principalId: actor.principalId,
              vaultIds,
              by: by.data,
              words: (request.query.q ?? "")
                .slice(0, 300)
                .split(/\s+/u)
                .filter(Boolean),
              limit: limit.data,
            })
          : [],
      };
    },
  );

  app.get<Route>("/v1/questions/:id", read, async (request, reply) => {
    const record = await own(request, reply);
    if (!record) return reply;
    const readable = await stillReadable(app, request, record);
    return {
      question: {
        ...record,
        ...(readable
          ? {}
          : {
              httpStatus: 403,
              response: { code: "ANSWER_NO_LONGER_READABLE" },
            }),
      },
    };
  });

  app.delete<Route>("/v1/questions/:id", read, async (request, reply) => {
    const actor = actorOf(request)!;
    const gone =
      actor.principalId &&
      Id.safeParse(request.params.id).success &&
      (await deleteQuestion(db, {
        id: request.params.id,
        principalId: actor.principalId,
      }));
    if (!gone) return reply.code(404).send({ code: "QUESTION_NOT_FOUND" });
    return { id: request.params.id };
  });
}
