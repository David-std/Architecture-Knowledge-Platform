import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  HISTORY_CONVERSATION_CHARACTERS,
  HistoryConversationWrite,
  HistoryEntryChange,
  HistoryEntryWrite,
  HistoryProposal,
  conversationMarkdown,
  conversationReader,
  findCredentials,
  historyMarkdown,
  withoutCredentials,
} from "@akp/contracts";
import {
  DecisionBehindEntry,
  ProposedDecisionChanged,
  correctHistoryEntry,
  replaceReturnedProposals,
  deleteHistoryConversation,
  deleteHistoryEntry,
  keepHistoryConversation,
  listHistoryConversations,
  listHistoryEntries,
  noteHistoryProposal,
  readDocumentsToChange,
  readHistoryConversation,
  readHistoryEntry,
  readVaultSpace,
  noteHistoryNewsSeen,
  readHistoryNews,
  readHistoryVersions,
  readWholeHistory,
  shareHistoryConversation,
  writeHistoryEntry,
  type HistoryEntry,
  type HistoryReader,
  type Postgres,
} from "@akp/postgres";
import {
  actorOf,
  audit,
  requirePermission,
  requirePrincipalAction,
} from "../auth.js";
import { withinAgentFloor } from "../agent-content-policy.js";
import { authorizedVaultIds } from "./knowledge.js";
import { forwardedCredentials } from "../forwarded-credentials.js";
import { findInHistory, historyReader } from "../history-search.js";
import { proposedChanges, type Related } from "../history-proposal.js";

const Id = z.string().guid();
const Language = z.enum(["es", "en"]).default("es");
const ListQuery = z
  .object({
    vaultId: Id.optional(),
    q: z.string().trim().max(500).optional(),
    mine: z.enum(["true", "false"]).optional(),
    before: z.string().datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30),
  })
  .strict();
/** A whole conversation, as it is after leaving out what the tools did. */
const CONVERSATION_BYTES = 64 * 1024 * 1024;
/** Its file, which is read as it arrives and may be nearly all tools. */
const FILE_BYTES = 1064 * 1024 * 1024;

/** The latest ones, when there are more: a page has to open somewhere. */
const MOST_EXPORTED = 2_000;

const markdownOf = (
  entry: Pick<HistoryEntry, "title" | "content" | "happenedAt" | "writtenBy">,
  language: "es" | "en",
  level = 1,
): string =>
  historyMarkdown(
    {
      title: entry.title,
      content: entry.content,
      happenedAt: new Date(entry.happenedAt).toISOString(),
      writtenBy: entry.writtenBy.name,
    },
    language,
    level,
  );

/**
 * What a proposal has to be for another of the same decision to be made. When
 * changes were asked for, the corrected one takes its place.
 */
const NOT_STANDING: ReadonlySet<string> = new Set([
  "REJECTED",
  "ROLLED_BACK",
  "CHANGES_REQUESTED",
]);

type Route = { Params: { id: string } };

export function registerProjectHistoryRoutes(
  app: FastifyInstance,
  db: Postgres,
): void {
  const guarded = (action: string, permission = "knowledge:read" as const) => ({
    preHandler: [requirePermission(permission), requirePrincipalAction(action)],
  });
  const reading = guarded("knowledge:read");
  const writing = guarded("workspace:event:append");

  async function readerOf(request: FastifyRequest): Promise<{
    reader: HistoryReader;
    spaceOf: (vaultId: string) => Promise<string | null>;
  } | null> {
    const reader = await historyReader(db, actorOf(request));
    return (
      reader && {
        reader,
        spaceOf: async (vaultId) =>
          reader.vaultIds.includes(vaultId)
            ? readVaultSpace(db, vaultId)
            : null,
      }
    );
  }
  /** The bases whose administrator may take out what others wrote in them. */
  const administeredBy = async (request: FastifyRequest): Promise<string[]> =>
    (await authorizedVaultIds(db, actorOf(request), "admin", true)).vaultIds;
  const mayDelete = async (
    request: FastifyRequest,
    one: { mine: boolean; visibility: string; vaultId: string },
  ): Promise<boolean> =>
    one.mine ||
    (one.visibility === "TEAM" &&
      (await administeredBy(request)).includes(one.vaultId));
  /**
   * What the whole team reads, and its assistants find, is written by who may
   * propose. Whoever only reads keeps notes that nobody else sees.
   */
  const notForTheTeam = async (
    request: FastifyRequest,
    reply: FastifyReply,
    vaultId: string,
    visibility: string | undefined,
  ): Promise<FastifyReply | null> =>
    visibility !== "TEAM" ||
    (
      await authorizedVaultIds(db, actorOf(request), "knowledge:propose", true)
    ).vaultIds.includes(vaultId)
      ? null
      : reply.code(403).send({ code: "HISTORY_TEAM_NEEDS_PROPOSE" });
  const invalid = (reply: FastifyReply, error: z.ZodError) =>
    reply.code(400).send({
      code: "INVALID_REQUEST",
      issues: error.issues.map(({ path, message }) => ({
        path: path.join("."),
        message,
      })),
    });
  const missing = (reply: FastifyReply) =>
    reply.code(404).send({ code: "HISTORY_NOT_FOUND" });
  /** Whoever writes it, what is kept for others carries no credentials. */
  const refused = (reply: FastifyReply, body: unknown) => {
    const findings = findCredentials(body);
    return findings.length
      ? reply.code(422).send({ code: "HISTORY_HAS_CREDENTIALS", findings })
      : null;
  };

  app.get("/v1/history", reading, async (request, reply) => {
    const parsed = ListQuery.safeParse(request.query);
    if (!parsed.success) return invalid(reply, parsed.error);
    const who = await readerOf(request);
    if (!who) return { entries: [] };
    const { q, mine, ...rest } = parsed.data;
    return {
      entries: q
        ? await findInHistory(db, who.reader, {
            queries: [q],
            vaultId: rest.vaultId,
            limit: rest.limit,
          })
        : await listHistoryEntries(db, who.reader, {
            ...rest,
            mine: mine === "true",
          }),
    };
  });

  // What is new for a person since they were last up to date, whichever of
  // their assistants asks: approved knowledge, and what the others did.
  app.get("/v1/history-news", reading, async (request, reply) => {
    const parsed = z
      .object({
        vaultId: Id,
        since: z.string().datetime({ offset: true }).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
      })
      .strict()
      .safeParse(request.query);
    if (!parsed.success) return invalid(reply, parsed.error);
    const who = await readerOf(request);
    if (!who || !(await who.spaceOf(parsed.data.vaultId)))
      return missing(reply);
    const news = await readHistoryNews(db, who.reader, parsed.data);
    const allowed = await withinAgentFloor(db, actorOf(request)!, [
      ...news.inForce.map(({ id }) => id),
      ...news.approved.flatMap(({ documents }) =>
        documents.flatMap(({ id }) => (id ? [id] : [])),
      ),
    ]);
    return {
      ...news,
      inForce: news.inForce.filter(({ id }) => allowed.has(id)),
      approved: news.approved
        .map((one) => ({
          ...one,
          // Without its document yet, it is still on its way to the index.
          documents: one.documents.filter(({ id }) => id && allowed.has(id)),
        }))
        .filter(({ documents }) => documents.length),
    };
  });

  app.post("/v1/history-news/seen", reading, async (request, reply) => {
    const parsed = z
      .object({ vaultId: Id, until: z.string().datetime({ offset: true }) })
      .strict()
      .safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error);
    const who = await readerOf(request);
    if (!who || !(await who.spaceOf(parsed.data.vaultId)))
      return missing(reply);
    await noteHistoryNewsSeen(db, {
      ...parsed.data,
      principalId: who.reader.principalId,
    });
    return { until: parsed.data.until };
  });

  // The whole log of a project, or only what one wrote, in one page.
  app.get("/v1/history-export", reading, async (request, reply) => {
    const parsed = z
      .object({
        vaultId: Id,
        mine: z.enum(["true", "false"]).optional(),
        language: Language,
      })
      .strict()
      .safeParse(request.query);
    if (!parsed.success) return invalid(reply, parsed.error);
    const { vaultId, mine, language } = parsed.data;
    const who = await readerOf(request);
    if (!who || !(await who.spaceOf(vaultId))) return missing(reply);
    const entries = await readWholeHistory(db, who.reader, {
      vaultId,
      mine: mine === "true",
      limit: MOST_EXPORTED,
    });
    return reply
      .type("text/markdown; charset=utf-8")
      .send(
        [
          `# ${language === "es" ? "Historial del proyecto" : "Project history"}`,
          ...entries.map((entry) => markdownOf(entry, language, 2)),
        ].join("\n\n"),
      );
  });

  app.post("/v1/history", writing, async (request, reply) => {
    const parsed = HistoryEntryWrite.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error);
    if (refused(reply, parsed.data)) return reply;
    const who = await readerOf(request);
    const spaceId = await who?.spaceOf(parsed.data.vaultId);
    if (!who || !spaceId)
      return reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
    if (
      await notForTheTeam(
        request,
        reply,
        parsed.data.vaultId,
        parsed.data.visibility,
      )
    )
      return reply;
    const { conversationId } = parsed.data;
    if (conversationId) {
      const conversation = await readHistoryConversation(
        db,
        who.reader,
        conversationId,
      );
      if (!conversation?.mine || conversation.vaultId !== parsed.data.vaultId)
        return reply.code(404).send({ code: "HISTORY_CONVERSATION_NOT_FOUND" });
    }
    const id = await writeHistoryEntry(db, {
      ...parsed.data,
      spaceId,
      principalId: who.reader.principalId,
      withConsulted: actorOf(request)?.principalKind === "AGENT_PROCESS",
    });
    await audit(
      db,
      request,
      "history.write",
      "history_entry",
      id,
      { vaultId: parsed.data.vaultId, visibility: parsed.data.visibility },
      spaceId,
    );
    return reply.code(201).send({ id, reviewed: false });
  });

  async function entryOf(
    request: FastifyRequest<Route>,
  ): Promise<{ entry: HistoryEntry; reader: HistoryReader } | null> {
    const who = await readerOf(request);
    if (!who || !Id.safeParse(request.params.id).success) return null;
    const entry = await readHistoryEntry(db, who.reader, request.params.id);
    return entry && { entry, reader: who.reader };
  }

  app.get<Route>("/v1/history/:id", reading, async (request, reply) => {
    const found = await entryOf(request);
    return found
      ? {
          entry: found.entry,
          reviewed: false,
          mayDelete: await mayDelete(request, found.entry),
        }
      : missing(reply);
  });

  app.get<Route>("/v1/history/:id/export", reading, async (request, reply) => {
    const language = Language.safeParse(
      (request.query as { language?: unknown }).language,
    );
    if (!language.success) return invalid(reply, language.error);
    const found = await entryOf(request);
    if (!found) return missing(reply);
    const { entry } = found;
    return reply
      .type("text/markdown; charset=utf-8")
      .send(markdownOf(entry, language.data));
  });

  // What an entry said before each time it was written again.
  app.get<Route>(
    "/v1/history/:id/versions",
    reading,
    async (request, reply) => {
      const found = await entryOf(request);
      return found
        ? { versions: await readHistoryVersions(db, found.entry.id) }
        : missing(reply);
    },
  );

  app.patch<Route>("/v1/history/:id", writing, async (request, reply) => {
    const parsed = HistoryEntryChange.safeParse(request.body);
    if (!parsed.success) return invalid(reply, parsed.error);
    if (refused(reply, parsed.data)) return reply;
    const who = await readerOf(request);
    if (!who || !Id.safeParse(request.params.id).success) return missing(reply);
    const before = await readHistoryEntry(db, who.reader, request.params.id);
    if (!before) return missing(reply);
    if (
      await notForTheTeam(
        request,
        reply,
        before.vaultId,
        parsed.data.visibility ?? before.visibility,
      )
    )
      return reply;
    let id: string | null;
    try {
      id = await correctHistoryEntry(
        db,
        who.reader,
        request.params.id,
        parsed.data,
      );
    } catch (error) {
      if (error instanceof DecisionBehindEntry)
        return reply.code(409).send({
          code: "HISTORY_BEHIND_A_DECISION",
          detail:
            "The team approved a decision of this entry and has to be able to read where it came from.",
        });
      if (error instanceof ProposedDecisionChanged)
        return reply.code(409).send({
          code: "HISTORY_DECISION_PROPOSED",
          decision: error.decision,
          detail:
            "This decision is proposed or approved: leave its text as it is, and write what changed as another decision.",
        });
      throw error;
    }
    if (!id) return missing(reply);
    await audit(db, request, "history.correct", "history_entry", id, {
      visibility: parsed.data.visibility ?? null,
    });
    return { id };
  });

  app.delete<Route>("/v1/history/:id", reading, async (request, reply) => {
    const actor = actorOf(request);
    const gone =
      actor?.principalId &&
      Id.safeParse(request.params.id).success &&
      (await deleteHistoryEntry(db, {
        id: request.params.id,
        principalId: actor.principalId,
        administers: await administeredBy(request),
      }));
    if (!gone) return missing(reply);
    await audit(
      db,
      request,
      "history.delete",
      "history_entry",
      request.params.id,
    );
    return { id: request.params.id };
  });

  /**
   * What is approved and speaks of these decisions: search says it, not the
   * writer. What this same entry already got approved is not compared again.
   */
  async function relatedTo(
    request: FastifyRequest,
    entry: HistoryEntry,
    decisions: readonly number[],
  ): Promise<Array<Related & { decisions: number[] }> | null> {
    const seen = new Map<string, Related & { decisions: number[] }>();
    for (const index of decisions) {
      const { decision, why } = entry.content.decisions[index]!;
      const found = await app.inject({
        method: "POST",
        url: "/v1/search",
        headers: forwardedCredentials(request),
        payload: {
          query: `${decision} ${why}`.slice(0, 900),
          spaceId: entry.spaceId,
          vaultId: entry.vaultId,
          limit: 12,
          view: "BRIEF",
        },
      });
      if (found.statusCode !== 200) return null;
      type Hit = Related & { path?: string; lifecycle?: string };
      const { hits, exploratoryHits } = found.json<{
        hits: Hit[];
        exploratoryHits: Hit[];
      }>();
      const own = `/${entry.id.slice(0, 8)}-`;
      const documents = new Map(
        [...hits, ...exploratoryHits]
          // What was replaced binds nobody: there is nothing to compare with.
          .filter(
            ({ path, lifecycle }) =>
              !path?.includes(own) && lifecycle !== "SUPERSEDED",
          )
          .map((hit) => [hit.documentId, hit]),
      );
      for (const { documentId, title, excerpt } of [
        ...documents.values(),
      ].slice(0, 6)) {
        const known = seen.get(documentId);
        if (known) known.decisions.push(index);
        else
          seen.set(documentId, {
            documentId,
            title,
            excerpt,
            decisions: [index],
          });
      }
    }
    return [...seen.values()];
  }

  /** The decisions asked for that the entry has; all of them by default. */
  const chosen = (
    entry: HistoryEntry,
    asked: readonly number[] | undefined,
  ): number[] | null => {
    const all = entry.content.decisions.map((_, index) => index);
    const wanted = asked?.length ? [...new Set(asked)] : all;
    return wanted.length && wanted.every((index) => all.includes(index))
      ? wanted
      : null;
  };

  app.get<Route>("/v1/history/:id/related", reading, async (request, reply) => {
    const asked = z
      .preprocess(
        (value) => (value === undefined ? undefined : [value].flat()),
        z.array(z.coerce.number().int().min(0)).max(40).optional(),
      )
      .safeParse((request.query as { decisions?: unknown }).decisions);
    if (!asked.success) return invalid(reply, asked.error);
    const found = await entryOf(request);
    if (!found) return missing(reply);
    const decisions = chosen(found.entry, asked.data);
    if (!decisions)
      return reply.code(404).send({ code: "HISTORY_DECISION_NOT_FOUND" });
    const related = await relatedTo(request, found.entry, decisions);
    return related
      ? {
          decisions: decisions.map((index) => ({
            decision: index,
            text: found.entry.content.decisions[index]!.decision,
            proposed: found.entry.proposals
              .filter((one) => one.decision === index)
              .map(({ kind, status, reviewId }) => ({
                kind,
                status,
                reviewId,
              })),
          })),
          related,
        }
      : reply.code(503).send({ code: "HISTORY_COMPARISON_UNAVAILABLE" });
  });

  app.post<Route>(
    "/v1/history/:id/proposals",
    {
      preHandler: [
        requirePermission("knowledge:propose"),
        requirePrincipalAction("knowledge:propose"),
      ],
    },
    async (request, reply) => {
      const parsed = HistoryProposal.safeParse(request.body ?? {});
      if (!parsed.success) return invalid(reply, parsed.error);
      const found = await entryOf(request);
      if (!found) return missing(reply);
      const { entry } = found;
      const { kind, evaluation } = parsed.data;
      const standing = (decision: number, of: typeof kind) =>
        entry.proposals.find(
          (one) =>
            one.decision === decision &&
            one.kind === of &&
            !NOT_STANDING.has(one.status),
        );
      const decisions = chosen(
        entry,
        parsed.data.decisions ??
          entry.content.decisions.flatMap((_, index) =>
            standing(index, kind) ||
            (kind === "policy" &&
              standing(index, "decision")?.status !== "APPROVED")
              ? []
              : [index],
          ),
      );
      if (!decisions)
        return reply.code(404).send({ code: "HISTORY_DECISION_NOT_FOUND" });
      // What only its writer reads is not taken to the review of the team.
      if (entry.visibility !== "TEAM")
        return reply.code(409).send({ code: "HISTORY_NOT_SHARED" });
      for (const decision of decisions) {
        const open = standing(decision, kind);
        if (open)
          return reply.code(409).send({
            code: "HISTORY_ALREADY_PROPOSED",
            decision,
            reviewId: open.reviewId,
          });
        if (
          kind === "policy" &&
          standing(decision, "decision")?.status !== "APPROVED"
        )
          return reply
            .code(409)
            .send({ code: "HISTORY_DECISION_NOT_APPROVED", decision });
      }
      const related = await relatedTo(request, entry, decisions);
      if (!related)
        return reply.code(503).send({ code: "HISTORY_COMPARISON_UNAVAILABLE" });
      const judged = new Set(evaluation.map(({ documentId }) => documentId));
      const unjudged = related.filter(
        ({ documentId }) => !judged.has(documentId),
      );
      if (unjudged.length)
        return reply.code(409).send({
          code: "HISTORY_NOT_COMPARED",
          detail:
            "Say of each of these approved documents whether what is proposed agrees with it, amends a part of it, replaces it or has nothing to do with it.",
          related: unjudged,
        });
      const against = evaluation.filter(
        ({ verdict }) => verdict === "CONTRADICTS",
      );
      if (against.length)
        return reply.code(409).send({
          code: "HISTORY_CONTRADICTS",
          detail:
            "Two rules that say the opposite cannot both be in force. A person says which one holds: propose it as REPLACES or AMENDS, or leave the decision out.",
          documentIds: against.map(({ documentId }) => documentId),
        });
      const changes = proposedChanges({
        entry,
        decisions,
        kind,
        evaluation,
        approved: await readDocumentsToChange(db, {
          vaultId: entry.vaultId,
          // Only what search gave: nobody changes what they did not compare.
          ids: related.map(({ documentId }) => documentId),
        }),
      });
      const created = await app.inject({
        method: "POST",
        url: "/v1/proposals",
        headers: forwardedCredentials(request),
        payload: {
          spaceId: entry.spaceId,
          vaultId: entry.vaultId,
          summary: changes[0]!.title,
          changes: changes.map(({ path, content, reason }) => ({
            path,
            content,
            reason,
          })),
        },
      });
      const body = created.json<{ reviewId?: string; status?: string }>();
      if (created.statusCode !== 201 || !body.reviewId)
        return reply.code(created.statusCode).send(body);
      // The one that came back to be changed is this one now.
      await replaceReturnedProposals(db, {
        entryId: entry.id,
        decisions,
        kind,
        by: body.reviewId,
      });
      await noteHistoryProposal(db, {
        reviewId: body.reviewId,
        entryId: entry.id,
        decisions,
        kind,
        evaluation: evaluation.map(({ documentId, verdict, why }) => ({
          documentId,
          verdict,
          why,
        })),
      });
      return reply.code(201).send({
        reviewId: body.reviewId,
        status: body.status,
        decisions,
        // As the person who reviews will read it.
        page: `/reviews/${body.reviewId}`,
        changes: changes.map(({ path, content }) => ({ path, content })),
      });
    },
  );

  app.get("/v1/history-conversations", reading, async (request, reply) => {
    const parsed = ListQuery.pick({
      vaultId: true,
      limit: true,
      q: true,
      before: true,
    }).safeParse(request.query);
    if (!parsed.success) return invalid(reply, parsed.error);
    const who = await readerOf(request);
    return {
      conversations: who
        ? await listHistoryConversations(db, who.reader, parsed.data)
        : [],
    };
  });

  async function keepConversation(
    request: FastifyRequest,
    reply: FastifyReply,
    conversation: unknown,
  ) {
    const parsed = HistoryConversationWrite.safeParse(conversation);
    if (!parsed.success) return invalid(reply, parsed.error);
    const who = await readerOf(request);
    const spaceId = await who?.spaceOf(parsed.data.vaultId);
    if (!who || !spaceId)
      return reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
    if (
      await notForTheTeam(
        request,
        reply,
        parsed.data.vaultId,
        parsed.data.visibility,
      )
    )
      return reply;
    let removed = 0;
    const clean = (text: string) => {
      const without = withoutCredentials(text);
      removed += without.removed;
      return without.text;
    };
    const { id, state, added } = await keepHistoryConversation(db, {
      ...parsed.data,
      title: clean(parsed.data.title),
      messages: parsed.data.messages.map((one) => ({
        ...one,
        text: clean(one.text),
      })),
      spaceId,
      principalId: who.reader.principalId,
    });
    await audit(
      db,
      request,
      "history.conversation.import",
      "history_conversation",
      id,
      {
        vaultId: parsed.data.vaultId,
        visibility: parsed.data.visibility,
        linesLeftOut: removed,
        state,
      },
      spaceId,
    );
    return reply
      .code(state === "NEW" ? 201 : 200)
      .send({ id, state, added, linesLeftOut: removed });
  }

  app.post(
    "/v1/history-conversations",
    { ...writing, bodyLimit: CONVERSATION_BYTES },
    (request, reply) => keepConversation(request, reply, request.body),
  );

  // The file of a conversation as a client keeps it, read line by line.
  void app.register(async (files) => {
    files.removeContentTypeParser("application/octet-stream");
    files.addContentTypeParser(
      "application/octet-stream",
      (_request, payload, done) => done(null, payload),
    );
    files.post(
      "/v1/history-conversations/file",
      { ...writing, bodyLimit: FILE_BYTES },
      async (request, reply) => {
        const query = z
          .object({
            vaultId: Id,
            title: z.string().trim().min(1).max(200),
            visibility: z.enum(["ME", "TEAM"]).default("ME"),
            // As a page to share, without keeping it here.
            onlyRead: z.enum(["true", "false"]).optional(),
            language: Language,
          })
          .strict()
          .safeParse(request.query);
        if (!query.success) return invalid(reply, query.error);
        const file = request.body;
        if (!(file instanceof Readable))
          return reply.code(400).send({ code: "UPLOAD_EMPTY" });
        const reader = conversationReader();
        let bytes = 0;
        file.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
        });
        for await (const line of createInterface({
          input: file,
          crlfDelay: Infinity,
        })) {
          reader.line(line);
          if (bytes > FILE_BYTES || reader.kept() > CONVERSATION_BYTES)
            return reply.code(413).send({ code: "CONVERSATION_TOO_LONG" });
        }
        const messages = reader.end();
        if (!messages.length)
          return reply.code(422).send(
            reader.conversations() > 1
              ? {
                  code: "SEVERAL_CONVERSATIONS",
                  conversations: reader.conversations(),
                }
              : { code: "NOT_A_CONVERSATION" },
          );
        if (
          messages.reduce((sum, { text }) => sum + text.length, 0) >
          HISTORY_CONVERSATION_CHARACTERS
        )
          return reply.code(413).send({ code: "CONVERSATION_TOO_LONG" });
        const { onlyRead, language, ...kept } = query.data;
        if (onlyRead === "true")
          return reply.type("text/markdown; charset=utf-8").send(
            conversationMarkdown(
              {
                title: kept.title,
                messages: messages.map((one) => ({
                  ...one,
                  text: withoutCredentials(one.text).text,
                })),
              },
              language,
            ),
          );
        const session = reader.session();
        return keepConversation(request, reply, {
          ...kept,
          messages,
          ...(session ? { session } : {}),
        });
      },
    );
  });

  async function conversationOf(request: FastifyRequest<Route>) {
    const who = await readerOf(request);
    return who && Id.safeParse(request.params.id).success
      ? readHistoryConversation(db, who.reader, request.params.id)
      : null;
  }

  app.get<Route>(
    "/v1/history-conversations/:id",
    reading,
    async (request, reply) => {
      const conversation = await conversationOf(request);
      return conversation
        ? {
            conversation,
            mayDelete: await mayDelete(request, conversation),
          }
        : missing(reply);
    },
  );

  app.get<Route>(
    "/v1/history-conversations/:id/export",
    reading,
    async (request, reply) => {
      const language = Language.safeParse(
        (request.query as { language?: unknown }).language,
      );
      if (!language.success) return invalid(reply, language.error);
      const conversation = await conversationOf(request);
      return conversation
        ? reply
            .type("text/markdown; charset=utf-8")
            .send(conversationMarkdown(conversation, language.data))
        : missing(reply);
    },
  );

  // Only a person shares or forgets a conversation: an agent has no route.
  app.patch<Route>(
    "/v1/history-conversations/:id",
    writing,
    async (request, reply) => {
      const actor = actorOf(request);
      const parsed = z
        .object({ visibility: z.enum(["ME", "TEAM"]) })
        .strict()
        .safeParse(request.body);
      if (!parsed.success) return invalid(reply, parsed.error);
      const who = await readerOf(request);
      const shared =
        who && Id.safeParse(request.params.id).success
          ? await readHistoryConversation(db, who.reader, request.params.id)
          : null;
      if (!shared) return missing(reply);
      if (
        await notForTheTeam(
          request,
          reply,
          shared.vaultId,
          parsed.data.visibility,
        )
      )
        return reply;
      const done =
        actor?.principalId &&
        Id.safeParse(request.params.id).success &&
        (await shareHistoryConversation(db, {
          id: request.params.id,
          principalId: actor.principalId,
          visibility: parsed.data.visibility,
        }));
      if (!done) return missing(reply);
      await audit(
        db,
        request,
        "history.conversation.share",
        "history_conversation",
        request.params.id,
        { visibility: parsed.data.visibility },
      );
      return { id: request.params.id };
    },
  );

  app.delete<Route>(
    "/v1/history-conversations/:id",
    reading,
    async (request, reply) => {
      const actor = actorOf(request);
      const gone =
        actor?.principalId &&
        Id.safeParse(request.params.id).success &&
        (await deleteHistoryConversation(db, {
          id: request.params.id,
          principalId: actor.principalId,
          administers: await administeredBy(request),
        }));
      if (!gone) return missing(reply);
      await audit(
        db,
        request,
        "history.conversation.delete",
        "history_conversation",
        request.params.id,
      );
      return { id: request.params.id };
    },
  );
}
