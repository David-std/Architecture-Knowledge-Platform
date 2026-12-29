import type { Postgres } from "./index.js";

/** What happened with the model of a task, for whoever chose it. */
export interface ModelRoleState {
  /** The last call to the model in use. */
  lastOkAt: Date | null;
  lastFailedAt: Date | null;
  lastError: string | null;
  /** Work left for assistants, when they do this task. */
  waiting: number;
  waitingSince: Date | null;
  lastAnsweredAt: Date | null;
  /** Documents that went on without this task: nobody did it, or it failed. */
  without: number;
}

/** Codes and names of our own; what a service says of an error is not kept. */
const errorCodeOf = (error: unknown): string => {
  const { name, message, status } = (error ?? {}) as {
    name?: string;
    message?: string;
    status?: number;
  };
  if (/^[A-Z][A-Z0-9_]{2,99}$/u.test(message ?? ""))
    // The writer of answers says who it is before what happened.
    return message!.replace(
      /^ANSWER_WRITER_(?:PROVIDER|ANTHROPIC|SERVICE)_(?:MODEL_)?/u,
      "MODEL_",
    );
  if (typeof status === "number") return `MODEL_PROVIDER_${status}`;
  if (name === "TimeoutError" || name === "AbortError") return "MODEL_TIMEOUT";
  if (name === "SyntaxError") return "MODEL_ANSWER_NOT_JSON";
  return name === "TypeError" ? "MODEL_UNREACHABLE" : "MODEL_FAILED";
};

/**
 * Keeps how a call to the model of a task went. It never stops the work that
 * made the call.
 */
export async function recordModelRoleUse(
  db: Postgres,
  use: { spaceId: string; role: string; model: string; error?: unknown },
): Promise<void> {
  const failed = "error" in use;
  try {
    await db.pool.query(
      `insert into model_role_uses(
         space_id,role,model,last_ok_at,last_failed_at,last_error)
       values($1,$2,$3,case when $4 then null else now() end,
              case when $4 then now() end,$5)
       on conflict (space_id,role) do update set
         model=excluded.model,
         last_ok_at=coalesce(excluded.last_ok_at,
           case when model_role_uses.model=excluded.model
                then model_role_uses.last_ok_at end),
         last_failed_at=coalesce(excluded.last_failed_at,
           case when model_role_uses.model=excluded.model
                then model_role_uses.last_failed_at end),
         last_error=case when $4 then excluded.last_error
           when model_role_uses.model=excluded.model
                then model_role_uses.last_error end`,
      [
        use.spaceId,
        use.role,
        use.model,
        failed,
        failed ? errorCodeOf(use.error) : null,
      ],
    );
  } catch {
    // What the model said matters more than keeping when it said it.
  }
}

/** A call to the model of a task, kept as one that went well or badly. */
export async function watchedModelCall<T>(
  db: Postgres,
  use: { spaceId: string; role: string; model: string },
  call: () => Promise<T>,
): Promise<T> {
  try {
    const answer = await call();
    await recordModelRoleUse(db, use);
    return answer;
  } catch (error) {
    await recordModelRoleUse(db, { ...use, error });
    throw error;
  }
}

/**
 * The sources whose document went on without the work of a task, from what
 * their last reading left written: nobody was chosen for it, the choice could
 * not be used, or it failed. Only these two tasks are part of a reading; the
 * others go over the documents that lack them by themselves.
 */
const WENT_WITHOUT: Readonly<Record<string, string>> = {
  IMAGE_READER: `(j.done#>>'{imageReading,status}' in ('NOT_CONFIGURED','WITHHELD','FAILED')
     or j.done#>>'{pageReading,status}' in ('NOT_CONFIGURED','WITHHELD')
     or j.done#>'{pageReading,pages}' @> '[{"outcome":"FAILED"}]')`,
  RELATION_EXTRACTOR: `(not j.done ? 'relationExtraction'
     or j.done#>>'{relationExtraction,status}' in ('UNAVAILABLE','FAILED','WITHHELD'))`,
};

/**
 * What the last reading of each source of a space left, with what was added
 * to its proposal afterwards. Those that wait for a review are apart: their
 * proposal is completed in place.
 */
const LAST_READINGS = `
  select distinct on (s.id) s.id source_id,s.vault_id,
         coalesce(r.impact_manifest->'compilation',
                  j.stage_outputs->'compilation') done,
         coalesce(r.status in ('PENDING','PUBLISHING'),false) under_review
    from sources s
    join ingest_jobs j on j.vault_id=s.vault_id
     and j.stage_outputs->>'sourceId'=s.id::text
     and j.stage_outputs ? 'compilation'
    left join reviews r on r.id::text=j.stage_outputs->>'reviewId'
   where s.space_id=$1 and s.status='ACTIVE' and j.state in
         ('REVIEW_REQUIRED','COMPLETED','NO_MATERIAL')
   order by s.id,j.created_at desc`;

export async function sourcesWithoutModelWork(
  db: Postgres,
  input: { spaceId: string; role: string; limit: number },
): Promise<Array<{ sourceId: string; vaultId: string }>> {
  const without = WENT_WITHOUT[input.role];
  if (!without) return [];
  const found = await db.pool.query<{ source_id: string; vault_id: string }>(
    `select j.source_id,j.vault_id from (${LAST_READINGS}) j
      where not j.under_review and ${without}
        and exists (
          select 1 from knowledge_documents d
           where d.vault_id=j.vault_id and d.lifecycle in ('ACTIVE','DISPUTED')
             and d.frontmatter->>'source_id'=j.source_id::text)
      order by j.source_id limit $2`,
    [input.spaceId, input.limit],
  );
  return found.rows.map((row) => ({
    sourceId: row.source_id,
    vaultId: row.vault_id,
  }));
}

export async function readModelRoleStates(
  db: Postgres,
  spaceId: string,
): Promise<Record<string, ModelRoleState>> {
  const states: Record<string, ModelRoleState> = {};
  const of = (role: string) =>
    (states[role] ??= {
      lastOkAt: null,
      lastFailedAt: null,
      lastError: null,
      waiting: 0,
      waitingSince: null,
      lastAnsweredAt: null,
      without: 0,
    });
  const [uses, tasks] = await Promise.all([
    db.pool.query<{
      role: string;
      last_ok_at: Date | null;
      last_failed_at: Date | null;
      last_error: string | null;
    }>(
      // What happened before the choice was last saved, maybe with another
      // key, says nothing of it.
      `select u.role,
              case when u.last_ok_at>=r.updated_at then u.last_ok_at end last_ok_at,
              case when u.last_failed_at>=r.updated_at
                   then u.last_failed_at end last_failed_at,
              case when u.last_failed_at>=r.updated_at
                   then u.last_error end last_error
         from model_role_uses u join space_model_roles r
           on r.space_id=u.space_id and r.role=u.role and r.model=u.model
        where u.space_id=$1`,
      [spaceId],
    ),
    db.pool.query<{
      role: string;
      waiting: number;
      since: Date | null;
      answered: Date | null;
    }>(
      `select role,count(*) filter (where answer is null)::int waiting,
              min(created_at) filter (where answer is null) since,
              max(answered_at) answered
         from model_tasks where space_id=$1 group by role`,
      [spaceId],
    ),
  ]);
  for (const row of uses.rows)
    Object.assign(of(row.role), {
      lastOkAt: row.last_ok_at,
      lastFailedAt: row.last_failed_at,
      lastError: row.last_error,
    });
  for (const row of tasks.rows)
    Object.assign(of(row.role), {
      waiting: row.waiting,
      waitingSince: row.since,
      lastAnsweredAt: row.answered,
    });
  for (const role of Object.keys(WENT_WITHOUT))
    of(role).without = (
      await sourcesWithoutModelWork(db, { spaceId, role, limit: 1000 })
    ).length;
  return states;
}
