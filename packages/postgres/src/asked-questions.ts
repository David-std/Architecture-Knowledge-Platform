import type { Postgres } from "./index.js";

const KEPT = 100;
/** Longer without a sign of life than this, and nobody is writing it. */
const SILENCE = "interval '75 seconds'";

export type QuestionState =
  /** Being answered now. */
  | "RUNNING"
  /** Left for the assistant of whoever asked. */
  | "WAITING"
  | "DONE"
  | "FAILED"
  /** It was being answered and the server stopped. */
  | "INTERRUPTED";

export interface AskedQuestion {
  id: string;
  kind: "ANSWER" | "SEARCH";
  /** Who asked: the person or one of their assistants. */
  askedBy: { kind: "PERSON" | "AGENT"; name: string };
  /** Something of its base was published since: it may say other things now. */
  changedSince: boolean;
  spaceId: string;
  vaultId: string | null;
  question: string;
  state: QuestionState;
  startedAt: Date;
  finishedAt: Date | null;
}
export interface AskedQuestionRecord extends AskedQuestion {
  request: Record<string, unknown>;
  httpStatus: number | null;
  response: Record<string, unknown> | null;
  /** Left for an assistant a moment ago, and it has not answered yet. */
  stillWaiting: boolean;
}

const BRIEF = `q.id,q.kind,q.space_id "spaceId",q.vault_id "vaultId",q.question,
  case when q.state='RUNNING' and q.alive_at<now()-${SILENCE}
       then 'INTERRUPTED' else q.state end state,
  q.started_at "startedAt",q.finished_at "finishedAt",
  jsonb_build_object(
    'kind',case when p.kind='AGENT_PROCESS' then 'AGENT' else 'PERSON' end,
    'name',coalesce(nullif(p.display_name,''),u.display_name,'')) "askedBy",
  exists(select 1 from knowledge_documents d
          where d.vault_id=q.vault_id
            and d.updated_at>coalesce(q.finished_at,q.started_at)) "changedSince"`;
const FROM = `asked_questions q
  join principals p on p.id=q.principal_id
  left join users u on u.id=p.user_id`;
/** A person and their assistants share what they asked. */
const FAMILY = `(select f.id from principals me
  join principals f on f.id=me.id or f.parent_principal_id=me.id
    or f.id=me.parent_principal_id
    or f.parent_principal_id=me.parent_principal_id
 where me.id=$1)`;

/**
 * Notes a question as being answered. False when that identifier is already
 * another principal's, or its answer is being written right now.
 */
export async function startQuestion(
  db: Postgres,
  input: {
    id: string;
    principalId: string;
    spaceId: string;
    vaultId: string | null;
    question: string;
    request: Record<string, unknown>;
  },
): Promise<boolean> {
  const started = await db.pool.query(
    `insert into asked_questions(id,principal_id,space_id,vault_id,question,request)
     values($1,$2,$3,$4,$5,$6::jsonb)
     on conflict(id) do update set
       state='RUNNING',alive_at=now(),finished_at=null
      where asked_questions.principal_id=excluded.principal_id
        and asked_questions.request=excluded.request
        and (asked_questions.state in ('WAITING','FAILED')
             or asked_questions.state='RUNNING'
                and asked_questions.alive_at<now()-${SILENCE})`,
    [
      input.id,
      input.principalId,
      input.spaceId,
      input.vaultId,
      input.question,
      JSON.stringify(input.request),
    ],
  );
  if (!started.rowCount) return false;
  // Asked again: the one that was left for an assistant is this same one.
  await db.pool.query(
    `delete from asked_questions
      where principal_id=$1 and id<>$2 and state='WAITING'
        and request=$3::jsonb`,
    [input.principalId, input.id, JSON.stringify(input.request)],
  );
  await forgetOldest(db, input.principalId, "ANSWER");
  return true;
}

export async function keepQuestionAlive(
  db: Postgres,
  id: string,
): Promise<void> {
  await db.pool.query(
    "update asked_questions set alive_at=now() where id=$1 and state='RUNNING'",
    [id],
  );
}

export async function finishQuestion(
  db: Postgres,
  input: {
    id: string;
    state: "WAITING" | "DONE" | "FAILED";
    httpStatus: number;
    response: Record<string, unknown>;
  },
): Promise<void> {
  await db.pool.query(
    `update asked_questions
        set state=$2,http_status=$3,response=$4::jsonb,finished_at=now()
      where id=$1 and state='RUNNING'`,
    [input.id, input.state, input.httpStatus, JSON.stringify(input.response)],
  );
}

/** What someone and their assistants asked in these bases, latest first. */
export async function listQuestions(
  db: Postgres,
  input: {
    principalId: string;
    vaultIds: readonly string[];
    /** Words the question has, in any order. */
    words?: readonly string[];
    by?: "PERSON" | "AGENT" | undefined;
    limit: number;
  },
): Promise<AskedQuestion[]> {
  const result = await db.pool.query<AskedQuestion>(
    `select ${BRIEF} from ${FROM}
      where q.principal_id in ${FAMILY}
        and (q.vault_id=any($2::uuid[])
             or q.vault_id is null and q.principal_id=$1)
        and not exists(select 1 from unnest($4::text[]) word
                        where position(lower(word) in lower(q.question))=0)
        and ($5::text is null
             or ($5='AGENT')=(p.kind='AGENT_PROCESS'))
      order by q.started_at desc limit $3`,
    [
      input.principalId,
      input.vaultIds,
      input.limit,
      [...(input.words ?? [])],
      input.by ?? null,
    ],
  );
  return result.rows;
}

export async function readQuestion(
  db: Postgres,
  input: { id: string; principalId: string },
): Promise<AskedQuestionRecord | null> {
  const result = await db.pool.query<AskedQuestionRecord>(
    `select ${BRIEF},q.request,q.http_status "httpStatus",q.response,
            q.state='WAITING' and q.finished_at>now()-interval '1 minute'
              and exists(select 1 from model_tasks t
                          where t.id::text=q.response->>'taskId'
                            and t.answer is null) "stillWaiting"
       from ${FROM} where q.id=$2 and q.principal_id in ${FAMILY}`,
    [input.principalId, input.id],
  );
  return result.rows[0] ?? null;
}

/** Notes a search with what it found; the same one again takes its place. */
export async function keepSearch(
  db: Postgres,
  input: {
    id: string;
    principalId: string;
    spaceId: string;
    vaultId: string;
    question: string;
    response: Record<string, unknown>;
  },
): Promise<void> {
  await db.pool.query(
    `with same as (
       delete from asked_questions
        where kind='SEARCH' and principal_id=$2 and vault_id=$4
          and md5(question)=md5($5) and question=$5)
     insert into asked_questions(id,kind,principal_id,space_id,vault_id,
       question,request,state,http_status,response,finished_at)
     values($1,'SEARCH',$2,$3,$4,$5,'{}'::jsonb,'DONE',200,$6::jsonb,now())`,
    [
      input.id,
      input.principalId,
      input.spaceId,
      input.vaultId,
      input.question,
      JSON.stringify(input.response),
    ],
  );
  await forgetOldest(db, input.principalId, "SEARCH");
}

/** Answers cost more than searches and are not pushed out by them. */
async function forgetOldest(
  db: Postgres,
  principalId: string,
  kind: "ANSWER" | "SEARCH",
): Promise<void> {
  await db.pool.query(
    `delete from asked_questions
      where principal_id=$1 and kind=$2 and state<>'RUNNING' and id in (
        select id from asked_questions where principal_id=$1 and kind=$2
         order by started_at desc offset ${KEPT})`,
    [principalId, kind],
  );
}

/**
 * A person forgets their questions and those of their assistants; an
 * assistant only its own, so that it cannot hide what others asked.
 */
export async function deleteQuestion(
  db: Postgres,
  input: { id: string; principalId: string },
): Promise<boolean> {
  const gone = await db.pool.query(
    `delete from asked_questions where id=$2 and principal_id in (
       select id from principals where id=$1 or parent_principal_id=$1)`,
    [input.principalId, input.id],
  );
  return Boolean(gone.rowCount);
}
