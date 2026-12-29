import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ModelRole } from "@akp/contracts";
import { z } from "zod";
import {
  answerModelTask,
  listWaitingModelTasks,
  readTakenModelTask,
  readTakenTaskImage,
  takeModelTask,
  type ModelTaskWorker,
  type Postgres,
} from "@akp/postgres";
import type { ObjectStore } from "@akp/object-store";
import { actorOf, audit, requirePermission } from "../auth.js";
import { drawnPage } from "../drawn-page.js";
import { authorizedVaultIds } from "./knowledge.js";

const ANSWER_BYTES = 256 * 1024;
/** What an assistant takes in one answer of a tool. */
const LARGEST_PAGE_BYTES = 700_000;
const Answer = z
  .object({
    answer: z.record(z.string(), z.unknown()),
    model: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

const Next = z.object({ role: ModelRole.optional() });

/**
 * Model work done by connected assistants. An agent takes a task of its
 * vault, answers it in the shape it asks for, and whoever asked goes on. The
 * answer has no more authority than that of any other model.
 */
export function registerModelTaskRoutes(
  app: FastifyInstance,
  db: Postgres,
  rawStore?: ObjectStore,
): void {
  /** Only an agent does tasks: a person decides, and a model proposes. */
  async function workerOf(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<ModelTaskWorker | null> {
    const actor = actorOf(request);
    if (actor?.principalKind === "AGENT_PROCESS" && actor.principalVaultId) {
      const scope = await authorizedVaultIds(db, actor, "source:read", true);
      if (scope.vaultIds.includes(actor.principalVaultId))
        return {
          principalId: actor.principalId,
          userId: actor.id,
          vaultId: actor.principalVaultId,
        };
    }
    await reply.code(403).send({ code: "MODEL_TASK_AGENT_REQUIRED" });
    return null;
  }

  app.get(
    "/v1/model-tasks",
    { preHandler: requirePermission("source:read") },
    async (request) => {
      const actor = actorOf(request)!;
      const scope = await authorizedVaultIds(db, actor, "source:read", true);
      return {
        tasks: await listWaitingModelTasks(db, {
          userId: actor.id,
          vaultIds: scope.vaultIds,
        }),
      };
    },
  );

  app.post(
    "/v1/model-tasks/next",
    { preHandler: requirePermission("source:read") },
    async (request, reply) => {
      const worker = await workerOf(request, reply);
      if (!worker) return;
      const input = Next.safeParse(request.body ?? {});
      if (!input.success)
        return reply.code(400).send({ code: "INVALID_REQUEST" });
      return { task: await takeModelTask(db, worker, input.data.role ?? null) };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/v1/model-tasks/:id/image",
    { preHandler: requirePermission("source:read") },
    async (request, reply) => {
      const worker = await workerOf(request, reply);
      if (!worker) return;
      const image = z.string().guid().safeParse(request.params.id).success
        ? await readTakenTaskImage(db, worker, request.params.id)
        : null;
      const stored = image && (await rawStore?.exists(image.sha256));
      if (!image || !stored || stored.key !== image.objectKey)
        return reply.code(404).send({ code: "MODEL_TASK_NOT_TAKEN" });
      if (image.page) {
        const drawn = await drawnPage(
          rawStore!,
          stored,
          { ...image, page: image.page },
          LARGEST_PAGE_BYTES,
        );
        if ("code" in drawn)
          return reply.code(drawn.status).send({ code: drawn.code });
        return reply
          .type(drawn.mediaType)
          .header("cache-control", "no-store")
          .send(drawn.image);
      }
      return reply
        .type(image.mediaType)
        .header("cache-control", "no-store")
        .send(await rawStore!.get(stored));
    },
  );

  app.post<{ Params: { id: string } }>(
    "/v1/model-tasks/:id/answer",
    {
      preHandler: requirePermission("source:read"),
      bodyLimit: ANSWER_BYTES,
    },
    async (request, reply) => {
      const worker = await workerOf(request, reply);
      if (!worker) return;
      const input = Answer.safeParse(request.body);
      if (
        !input.success ||
        !z.string().guid().safeParse(request.params.id).success
      )
        return reply.code(400).send({ code: "INVALID_REQUEST" });
      const task = await readTakenModelTask(db, worker, request.params.id);
      if (!task) return reply.code(404).send({ code: "MODEL_TASK_NOT_TAKEN" });
      const shape = z
        .fromJSONSchema(task.answerSchema)
        .safeParse(input.data.answer);
      if (!shape.success)
        return reply.code(422).send({
          code: "MODEL_TASK_ANSWER_INVALID",
          issues: shape.error.issues.slice(0, 20).map(({ path, message }) => ({
            path: path.join("."),
            message,
          })),
        });
      const answered = await answerModelTask(db, worker, {
        taskId: request.params.id,
        answer: input.data.answer,
        declaredModel: input.data.model ?? null,
      });
      if (!answered)
        return reply.code(404).send({ code: "MODEL_TASK_NOT_TAKEN" });
      await audit(
        db,
        request,
        "model_task.answer",
        "model_task",
        request.params.id,
        {
          role: task.role,
          vaultId: worker.vaultId,
          declaredModel: input.data.model ?? null,
        },
      );
      return { id: request.params.id, answered: true };
    },
  );
}
