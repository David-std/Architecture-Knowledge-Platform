import { createHash } from "node:crypto";
import type { Postgres } from "./index.js";

/** How long an assistant has a task before another one may take it. */
export const MODEL_TASK_MINUTES = 10;
/** Work nobody asks for any more is forgotten, answered or not. */
const FORGOTTEN_AFTER_DAYS = 14;

export interface ModelTaskRequest {
  spaceId: string;
  vaultId: string;
  role: string;
  title: string;
  instructions: string;
  material: string;
  answerSchema: Record<string, unknown>;
  requestedBy: string | null;
  /** A picture to look at: that of this source. */
  imageSourceId?: string;
  /** Only this page of it, when it is a document. */
  imagePage?: number;
}

export interface ModelTask {
  id: string;
  role: string;
  vaultId: string;
  title: string;
  instructions: string;
  material: string;
  answerSchema: Record<string, unknown>;
  takenUntil: Date;
  /** It comes with a picture, which is asked for apart. */
  image: boolean;
}

const requestHash = (request: ModelTaskRequest): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        request.role,
        request.instructions,
        request.material,
        request.answerSchema,
        ...(request.imageSourceId ? [request.imageSourceId] : []),
        ...(request.imagePage ? [request.imagePage] : []),
      ]),
    )
    .digest("hex");

/**
 * The answer an assistant gave to this exact request, or null while it waits.
 * Asking leaves the request where assistants find it.
 */
export async function askAssistant(
  db: Postgres,
  request: ModelTaskRequest,
): Promise<{ taskId: string; answer: unknown }> {
  await db.pool.query(
    `delete from model_tasks
      where vault_id=$1 and asked_at < now()-make_interval(days => $2)`,
    [request.vaultId, FORGOTTEN_AFTER_DAYS],
  );
  const kept = await db.pool.query<{ id: string; answer: unknown }>(
    `insert into model_tasks(
       space_id,vault_id,role,request_hash,title,instructions,material,
       answer_schema,requested_by,image_source_id,image_page
     ) values($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11)
     on conflict (vault_id,role,request_hash,
       coalesce(requested_by,'00000000-0000-0000-0000-000000000000'::uuid))
     do update set asked_at=now()
     returning id,answer`,
    [
      request.spaceId,
      request.vaultId,
      request.role,
      requestHash(request),
      request.title.trim().slice(0, 300) || request.role,
      request.instructions,
      request.material,
      JSON.stringify(request.answerSchema),
      request.requestedBy,
      request.imageSourceId ?? null,
      request.imagePage ?? null,
    ],
  );
  const row = kept.rows[0]!;
  return { taskId: row.id, answer: row.answer };
}

export interface ModelTaskWorker {
  principalId: string;
  userId: string;
  vaultId: string;
}

/** What an assistant may do: the work of its vault, and its person's own. */
const WITHIN_REACH =
  "vault_id=$1 and (requested_by is null or requested_by=$2)";

export async function takeModelTask(
  db: Postgres,
  worker: ModelTaskWorker,
  /** Only this kind of work, when somebody asked for it. */
  role: string | null = null,
): Promise<ModelTask | null> {
  const taken = await db.pool.query<{
    id: string;
    role: string;
    vault_id: string;
    title: string;
    instructions: string;
    material: string;
    answer_schema: Record<string, unknown>;
    taken_until: Date;
    image: boolean;
  }>(
    `update model_tasks
        set taken_by=$3,taken_until=now()+make_interval(mins => $4)
      where id=(
        select id from model_tasks
         where ${WITHIN_REACH} and answer is null
           and ($5::text is null or role=$5)
           and (taken_until is null or taken_until<now() or taken_by=$3)
         -- A person who waits goes first; what one has already, before more.
         order by (taken_by=$3 and taken_until>now()) desc nulls last,
                  (requested_by is not null) desc, created_at
         for update skip locked limit 1
      )
      returning id,role,vault_id,title,instructions,material,answer_schema,
                taken_until,image_source_id is not null image`,
    [
      worker.vaultId,
      worker.userId,
      worker.principalId,
      MODEL_TASK_MINUTES,
      role,
    ],
  );
  const row = taken.rows[0];
  return row
    ? {
        id: row.id,
        role: row.role,
        vaultId: row.vault_id,
        title: row.title,
        instructions: row.instructions,
        material: row.material,
        answerSchema: row.answer_schema,
        takenUntil: row.taken_until,
        image: row.image,
      }
    : null;
}

/** A task this assistant has now, to check its answer against. */
export async function readTakenModelTask(
  db: Postgres,
  worker: ModelTaskWorker,
  taskId: string,
): Promise<{ role: string; answerSchema: Record<string, unknown> } | null> {
  const found = await db.pool.query<{
    role: string;
    answer_schema: Record<string, unknown>;
  }>(
    `select role,answer_schema from model_tasks
      where ${WITHIN_REACH} and id=$4 and answer is null
        and taken_by=$3 and taken_until>now()`,
    [worker.vaultId, worker.userId, worker.principalId, taskId],
  );
  const row = found.rows[0];
  return row ? { role: row.role, answerSchema: row.answer_schema } : null;
}

/** The stored picture of a task this assistant has now. */
export async function readTakenTaskImage(
  db: Postgres,
  worker: ModelTaskWorker,
  taskId: string,
): Promise<{
  sha256: string;
  objectKey: string;
  mediaType: string;
  /** The page of it to look at; the whole of it when there is none. */
  page: number | null;
} | null> {
  const found = await db.pool.query<{
    sha256: string;
    object_key: string;
    media_type: string;
    image_page: number | null;
  }>(
    `select s.sha256,s.object_key,s.media_type,t.image_page
       from model_tasks t join sources s on s.id=t.image_source_id
      where t.vault_id=$1 and (t.requested_by is null or t.requested_by=$2)
        and t.id=$4 and t.answer is null and t.taken_by=$3
        and t.taken_until>now() and s.vault_id=t.vault_id
        and (s.media_type like 'image/%'
             or (t.image_page is not null and s.media_type='application/pdf'))`,
    [worker.vaultId, worker.userId, worker.principalId, taskId],
  );
  const row = found.rows[0];
  return row
    ? {
        sha256: row.sha256,
        objectKey: row.object_key,
        mediaType: row.media_type,
        page: row.image_page,
      }
    : null;
}

export async function answerModelTask(
  db: Postgres,
  worker: ModelTaskWorker,
  input: { taskId: string; answer: unknown; declaredModel: string | null },
): Promise<boolean> {
  const answered = await db.pool.query(
    `update model_tasks
        set answer=$5::jsonb,declared_model=$6,answered_by=$3,
            answered_at=now(),taken_by=null,taken_until=null
      where ${WITHIN_REACH} and id=$4 and answer is null
        and taken_by=$3 and taken_until>now()`,
    [
      worker.vaultId,
      worker.userId,
      worker.principalId,
      input.taskId,
      JSON.stringify(input.answer),
      input.declaredModel,
    ],
  );
  return Boolean(answered.rowCount);
}

export interface WaitingModelTask {
  id: string;
  role: string;
  vaultId: string;
  title: string;
  mine: boolean;
  taken: boolean;
  createdAt: Date;
}

export async function listWaitingModelTasks(
  db: Postgres,
  input: { userId: string; vaultIds: readonly string[] },
): Promise<WaitingModelTask[]> {
  const waiting = await db.pool.query<{
    id: string;
    role: string;
    vault_id: string;
    title: string;
    mine: boolean;
    taken: boolean;
    created_at: Date;
  }>(
    `select id,role,vault_id,title,requested_by is not null mine,
            coalesce(taken_until>now(),false) taken,created_at
       from model_tasks
      where vault_id=any($1::uuid[]) and answer is null
        and (requested_by is null or requested_by=$2)
      order by (requested_by is not null) desc,created_at limit 200`,
    [input.vaultIds, input.userId],
  );
  return waiting.rows.map((row) => ({
    id: row.id,
    role: row.role,
    vaultId: row.vault_id,
    title: row.title,
    mine: row.mine,
    taken: row.taken,
    createdAt: row.created_at,
  }));
}
