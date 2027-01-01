import { createHash } from "node:crypto";
import { withPostgresTransaction, type Postgres } from "./index.js";

/** What an entry says, structurally compatible with @akp/contracts. */
export interface HistoryEntryContent {
  asked?: string | undefined;
  done: string;
  results?: string | undefined;
  decisions: Array<{
    decision: string;
    why: string;
    decidedBy: "PERSON" | "AGENT";
    leftAside: Array<{ option: string; why: string }>;
  }>;
  pending?: string | undefined;
  references: Array<{
    kind: "COMMIT" | "PULL_REQUEST" | "FILE" | "DOCUMENT" | "LINK";
    value: string;
  }>;
}
interface Message {
  by: "PERSON" | "AGENT";
  at: string | null;
  text: string;
}
type Evaluation = Array<{
  documentId: string;
  verdict: "AGREES" | "AMENDS" | "REPLACES" | "CONTRADICTS" | "UNRELATED";
  why: string;
}>;

/** Who asks: what they may read is decided before, by whole bases. */
export interface HistoryReader {
  principalId: string;
  vaultIds: readonly string[];
  /** Not what others wrote: a base can keep unapproved text from agents. */
  onlyMine?: boolean | undefined;
}

export interface HistoryAuthor {
  kind: "PERSON" | "AGENT";
  name: string;
  /** The person an assistant works for. */
  person: string;
}

export interface HistoryEntrySummary {
  id: string;
  vaultId: string;
  spaceId: string;
  title: string;
  visibility: "ME" | "TEAM";
  writtenBy: HistoryAuthor;
  /** Whether it is of who asks, or of one of their assistants. */
  mine: boolean;
  decisions: number;
  conversationId: string | null;
  happenedAt: Date;
  updatedAt: Date;
}

export interface HistoryProposalState {
  reviewId: string;
  decision: number;
  kind: "decision" | "policy";
  status: string;
  /** What whoever decided it said. */
  reason: string | null;
  evaluation: Evaluation;
}

/** Something asked of AKP while working, with the first it gave. */
export interface HistoryConsulted {
  question: string;
  kind: "SEARCH" | "ANSWER";
  at: string;
  found: Array<{ documentId: string; title: string; confirmed: boolean }>;
}

export interface HistoryEntry extends HistoryEntrySummary {
  content: HistoryEntryContent;
  consulted: HistoryConsulted[];
  /** How many times it was written again. */
  corrections: number;
  proposals: HistoryProposalState[];
}

/** A person and their assistants write one history between them. */
const FAMILY = `(select f.id from principals me
  join principals f on f.id=me.id or f.parent_principal_id=me.id
    or f.id=me.parent_principal_id
    or f.parent_principal_id=me.parent_principal_id
 where me.id=$1)`;
const AUTHOR = `jsonb_build_object(
  'kind',case when p.kind='AGENT_PROCESS' then 'AGENT' else 'PERSON' end,
  'name',coalesce(nullif(p.display_name,''),u.display_name,''),
  'person',coalesce(u.display_name,'')) "writtenBy"`;
const PEOPLE = `join principals p on p.id=e.principal_id
  left join users u on u.id=p.user_id`;
const SUMMARY = `e.id,e.vault_id "vaultId",e.space_id "spaceId",e.title,
  e.visibility,${AUTHOR},e.principal_id in ${FAMILY} mine,
  jsonb_array_length(coalesce(e.content->'decisions','[]'::jsonb)) decisions,
  e.conversation_id "conversationId",e.happened_at "happenedAt",
  e.updated_at "updatedAt"`;
const mayRead = ({ onlyMine }: HistoryReader): string =>
  `e.vault_id=any($2::uuid[]) and (${onlyMine ? "" : "e.visibility='TEAM' or "}e.principal_id in ${FAMILY})`;

/** Everything an entry says, to look for its words. */
const searchText = (title: string, content: HistoryEntryContent): string =>
  [
    title,
    content.asked,
    content.done,
    content.results,
    ...content.decisions.flatMap(({ decision, why, leftAside }) => [
      decision,
      why,
      ...leftAside.flatMap((one) => [one.option, one.why]),
    ]),
    content.pending,
    ...content.references.map(({ value }) => value),
  ]
    .filter(Boolean)
    .join("\n");

/**
 * What this same writer asked in this base since its last entry, a day at
 * most. Only the writer: not what its person or their other agents asked.
 */
const CONSULTED = `coalesce((
  select jsonb_agg(one order by at) from (
    select q.started_at at,jsonb_build_object(
        'question',left(q.question,500),'kind',q.kind,'at',q.started_at,
        'found',coalesce((
          select jsonb_agg(jsonb_build_object(
              'documentId',f.passage->>'documentId',
              'title',left(coalesce(f.passage->>'title',''),200),
              'confirmed',coalesce((f.passage->>'confirmed')::boolean,true))
              order by f.place)
            from (select passage,place from jsonb_array_elements(case
                when jsonb_typeof(q.response->'passages')='array'
                  then q.response->'passages'
                when jsonb_typeof(q.response->'evidence')='array'
                  then q.response->'evidence'
                else '[]'::jsonb end) with ordinality t(passage,place)
              where place<=3) f),'[]'::jsonb)) one
      from asked_questions q
     where q.principal_id=$3 and q.vault_id=$2 and q.state='DONE'
       and q.started_at>greatest(now()-interval '1 day',coalesce(
             (select max(h.created_at) from history_entries h
               where h.principal_id=$3 and h.vault_id=$2),'-infinity'))
     order by q.started_at desc limit 40) latest),'[]'::jsonb)`;

export async function writeHistoryEntry(
  db: Postgres,
  input: {
    spaceId: string;
    vaultId: string;
    principalId: string;
    title: string;
    content: HistoryEntryContent;
    visibility: "ME" | "TEAM";
    happenedAt?: string | undefined;
    conversationId?: string | undefined;
    /** Add what the writer asked AKP since what it wrote before. */
    withConsulted: boolean;
  },
): Promise<string> {
  const { rows } = await db.pool.query<{ id: string }>(
    `insert into history_entries(space_id,vault_id,principal_id,title,content,
       visibility,happened_at,conversation_id,search_text,consulted)
     values($1,$2,$3,$4,$5::jsonb,$6,coalesce($7::timestamptz,now()),$8,$9,
       case when $10::boolean then ${CONSULTED} else '[]'::jsonb end)
     returning id`,
    [
      input.spaceId,
      input.vaultId,
      input.principalId,
      input.title,
      JSON.stringify(input.content),
      input.visibility,
      input.happenedAt ?? null,
      input.conversationId ?? null,
      searchText(input.title, input.content),
      input.withConsulted,
    ],
  );
  return rows[0]!.id;
}

/** A decision that was proposed is the one its reviewers read. */
export class ProposedDecisionChanged extends Error {
  constructor(readonly decision: string) {
    super("HISTORY_DECISION_PROPOSED");
  }
}

/** The team has to be able to read where what it approved came from. */
export class DecisionBehindEntry extends Error {
  constructor() {
    super("HISTORY_BEHIND_A_DECISION");
  }
}

/** The words of the latest entries that somebody may read. */
export async function readHistoryTexts(
  db: Postgres,
  reader: HistoryReader,
  input: { vaultId?: string | undefined; limit: number },
): Promise<string[]> {
  const { rows } = await db.pool.query<{ text: string }>(
    `select e.search_text text from history_entries e
      where ${mayRead(reader)} and ($3::uuid is null or e.vault_id=$3)
      order by e.happened_at desc,e.id limit $4`,
    [reader.principalId, reader.vaultIds, input.vaultId ?? null, input.limit],
  );
  return rows.map(({ text }) => text);
}

/**
 * Keeps each proposal with its decision when an entry is written again: they
 * are told by what they decide and not by their place, so that nothing nobody
 * approved is taken for approved.
 */
async function followProposals(
  client: {
    query: (
      sql: string,
      values: unknown[],
    ) => Promise<{
      rows: Array<{ review_id: string; decision: number; returned: boolean }>;
    }>;
  },
  id: string,
  before: HistoryEntryContent,
  after: HistoryEntryContent,
): Promise<void> {
  const { rows } = await client.query(
    `select h.review_id,h.decision,r.status='CHANGES_REQUESTED' returned
       from history_proposals h
       join reviews r on r.id=h.review_id
      where h.entry_id=$1 and r.status not in ('REJECTED','ROLLED_BACK')`,
    [id],
  );
  const placeOf = (decision: number) => {
    const text = before.decisions[decision]?.decision ?? "";
    return {
      text,
      place: after.decisions.findIndex((one) => one.decision === text),
    };
  };
  const moved = rows.map(({ review_id, decision, returned }) => {
    const { text, place } = placeOf(decision);
    if (place >= 0) return { review_id, decision, place };
    // Sent back to be changed: that its text is another is what was asked.
    if (!returned) throw new ProposedDecisionChanged(text);
    return { review_id, decision, place: decision };
  });
  // Two of one review cannot be the same decision.
  for (const one of moved)
    while (
      moved.some(
        (other) =>
          other !== one &&
          other.review_id === one.review_id &&
          other.place === one.place,
      )
    )
      one.place += 1;
  if (moved.every(({ decision, place }) => decision === place)) return;
  // Out of the way first: two of a proposal may change places.
  await client.query(
    "update history_proposals set decision=decision+1000 where entry_id=$1",
    [id],
  );
  for (const { review_id, decision, place } of moved)
    await client.query(
      `update history_proposals set decision=$3
        where review_id=$1 and decision=$2`,
      [review_id, decision + 1000, place],
    );
}

/**
 * Corrects an entry of whoever writes, or of one of their assistants, and
 * keeps what it said. Null when it is not theirs.
 */
export async function correctHistoryEntry(
  db: Postgres,
  reader: HistoryReader,
  id: string,
  change: {
    title?: string | undefined;
    content?: HistoryEntryContent | undefined;
    visibility?: "ME" | "TEAM" | undefined;
  },
): Promise<string | null> {
  const client = await db.pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query<{
      title: string;
      content: HistoryEntryContent;
      visibility: "ME" | "TEAM";
    }>(
      `select e.title,e.content,e.visibility from history_entries e
        where e.id=$3 and e.vault_id=any($2::uuid[])
          and e.principal_id in ${FAMILY} for update`,
      [reader.principalId, reader.vaultIds, id],
    );
    const before = rows[0];
    if (!before) {
      await client.query("rollback");
      return null;
    }
    if (change.visibility === "ME" && before.visibility === "TEAM") {
      const approved = await client.query(
        `select 1 from history_proposals h join reviews r on r.id=h.review_id
          where h.entry_id=$1 and r.status='APPROVED' limit 1`,
        [id],
      );
      if (approved.rowCount) throw new DecisionBehindEntry();
    }
    const title = change.title ?? before.title;
    const content = change.content ?? before.content;
    if (change.content)
      await followProposals(client, id, before.content, content);
    if (change.title !== undefined || change.content !== undefined)
      await client.query(
        `insert into history_entry_versions(entry_id,version,principal_id,title,content)
         select $1,coalesce(max(version),0)+1,$2,$3,$4::jsonb
           from history_entry_versions where entry_id=$1`,
        [id, reader.principalId, before.title, JSON.stringify(before.content)],
      );
    await client.query(
      `update history_entries
          set title=$2,content=$3::jsonb,search_text=$4,
              visibility=coalesce($5,visibility),updated_at=now()
        where id=$1`,
      [
        id,
        title,
        JSON.stringify(content),
        searchText(title, content),
        change.visibility ?? null,
      ],
    );
    await client.query("commit");
    return id;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function readHistoryEntry(
  db: Postgres,
  reader: HistoryReader,
  id: string,
): Promise<HistoryEntry | null> {
  const { rows } = await db.pool.query<HistoryEntry>(
    `select ${SUMMARY},e.content,e.consulted,
       (select count(*)::int from history_entry_versions v
         where v.entry_id=e.id) corrections,
       coalesce((select jsonb_agg(jsonb_build_object(
           'reviewId',h.review_id,'decision',h.decision,'kind',h.kind,
           'status',r.status,'reason',r.decision_reason,
           'evaluation',h.evaluation) order by h.created_at)
         from history_proposals h join reviews r on r.id=h.review_id
        where h.entry_id=e.id),'[]'::jsonb) proposals
       from history_entries e ${PEOPLE}
      where ${mayRead(reader)} and e.id=$3`,
    [reader.principalId, reader.vaultIds, id],
  );
  return rows[0] ?? null;
}

export async function readHistoryVersions(
  db: Postgres,
  entryId: string,
): Promise<
  Array<{
    version: number;
    title: string;
    content: HistoryEntryContent;
    replacedAt: Date;
  }>
> {
  const { rows } = await db.pool.query(
    `select version,title,content,replaced_at "replacedAt"
       from history_entry_versions where entry_id=$1 order by version desc`,
    [entryId],
  );
  return rows as never;
}

export async function listHistoryEntries(
  db: Postgres,
  reader: HistoryReader,
  input: {
    vaultId?: string | undefined;
    mine?: boolean | undefined;
    before?: string | undefined;
    limit: number;
  },
): Promise<HistoryEntrySummary[]> {
  const { rows } = await db.pool.query<HistoryEntrySummary>(
    `select ${SUMMARY} from history_entries e ${PEOPLE}
      where ${mayRead(reader)}
        and ($3::uuid is null or e.vault_id=$3)
        and (not $4::boolean or e.principal_id in ${FAMILY})
        and ($5::timestamptz is null or e.happened_at<$5)
      order by e.happened_at desc,e.id limit $6`,
    [
      reader.principalId,
      reader.vaultIds,
      input.vaultId ?? null,
      input.mine ?? false,
      input.before ?? null,
      input.limit,
    ],
  );
  return rows;
}

/** Every entry of a base, whole and from the first, to take it elsewhere. */
export async function readWholeHistory(
  db: Postgres,
  reader: HistoryReader,
  input: { vaultId: string; mine: boolean; limit: number },
): Promise<Array<HistoryEntrySummary & { content: HistoryEntryContent }>> {
  const { rows } = await db.pool.query<
    HistoryEntrySummary & { content: HistoryEntryContent }
  >(
    `select * from (
       select ${SUMMARY},e.content from history_entries e ${PEOPLE}
        where ${mayRead(reader)} and e.vault_id=$3
          and (not $4::boolean or e.principal_id in ${FAMILY})
        order by e.happened_at desc,e.id limit $5) latest
      order by "happenedAt",id`,
    [
      reader.principalId,
      reader.vaultIds,
      input.vaultId,
      input.mine,
      input.limit,
    ],
  );
  return rows;
}

export interface HistoryFound extends HistoryEntrySummary {
  /** The share of what is asked that it has, by how rare each word is. */
  share: number;
  text: string;
}

/**
 * The entries that speak of something. Each term comes in all its forms, as
 * the starts of words, and counts by how few entries have it.
 */
export async function searchHistoryEntries(
  db: Postgres,
  reader: HistoryReader,
  input: {
    vaultId?: string | undefined;
    terms: ReadonlyArray<readonly string[]>;
    leastShare: number;
    limit: number;
  },
): Promise<HistoryFound[]> {
  const terms = input.terms
    .map((forms) =>
      forms
        .map((form) => form.replace(/[^\p{L}\p{N}]/gu, ""))
        .filter(Boolean)
        .map((form) => `${form}:*`)
        .join(" | "),
    )
    .filter(Boolean);
  if (!terms.length) return [];
  const { rows } = await db.pool.query<HistoryFound>(
    `with asked as materialized (
       select term::tsquery term,ordinality
         from unnest($4::text[]) with ordinality t(term,ordinality)),
     readable as materialized (
       select e.* from history_entries e
        where ${mayRead(reader)} and ($3::uuid is null or e.vault_id=$3)),
     weighed as materialized (
       select a.term,ln(1+(select count(*) from readable)::float8
                /(1+(select count(*) from readable e
                      where e.search_vector @@ a.term))) worth
         from asked a),
     found as (
       select e.id,sum(w.worth) got from readable e
         join weighed w on e.search_vector @@ w.term group by e.id)
     select ${SUMMARY},e.search_text text,
            f.got/nullif((select sum(worth) from weighed),0) share
       from found f join readable e on e.id=f.id ${PEOPLE}
      where f.got>=$5*(select sum(worth) from weighed)
      order by share desc,e.happened_at desc limit $6`,
    [
      reader.principalId,
      reader.vaultIds,
      input.vaultId ?? null,
      terms,
      input.leastShare,
      input.limit,
    ],
  );
  return rows;
}

/**
 * The person whose it is deletes it, not an assistant of theirs; or who
 * administers its base, when the team can see it.
 */
export async function deleteHistoryEntry(
  db: Postgres,
  input: { id: string; principalId: string; administers: readonly string[] },
): Promise<boolean> {
  const gone = await db.pool.query(
    `delete from history_entries where id=$2 and (principal_id in (
       select id from principals where id=$1 or parent_principal_id=$1)
       or visibility='TEAM' and vault_id=any($3::uuid[]))`,
    [input.principalId, input.id, input.administers],
  );
  return Boolean(gone.rowCount);
}

export interface HistoryConversationSummary {
  id: string;
  vaultId: string;
  title: string;
  visibility: "ME" | "TEAM";
  writtenBy: HistoryAuthor;
  mine: boolean;
  messageCount: number;
  createdAt: Date;
  updatedAt: Date;
}
export interface HistoryConversation extends HistoryConversationSummary {
  messages: Message[];
}

const CONVERSATION = `e.id,e.vault_id "vaultId",e.title,e.visibility,${AUTHOR},
  e.principal_id in ${FAMILY} mine,
  jsonb_array_length(e.messages) "messageCount",e.created_at "createdAt",
  e.updated_at "updatedAt"`;

const sameMessage = (one: Message, other: Message): boolean =>
  one.by === other.by && one.text === other.text;

/** Whether a conversation goes on with all of another one. */
const goesOnWith = (
  longer: readonly Message[],
  shorter: readonly Message[],
): boolean =>
  longer.length >= shorter.length &&
  shorter.every(
    (message, index) =>
      sameMessage(message, longer[index]!) ||
      // The last turn may have been cut in the middle.
      (index === shorter.length - 1 &&
        message.by === longer[index]!.by &&
        longer[index]!.text.startsWith(message.text)),
  );

export type ConversationKept = "NEW" | "UPDATED" | "UP_TO_DATE";

/**
 * Keeps a conversation. It is known by the code its client gives it, or
 * without one by going on with all of what there was; then it takes its own
 * place. An older copy changes nothing, and any other is one more, whatever
 * its file is called.
 */
export async function keepHistoryConversation(
  db: Postgres,
  input: {
    spaceId: string;
    vaultId: string;
    principalId: string;
    title: string;
    messages: readonly Message[];
    visibility: "ME" | "TEAM";
    session?: string | undefined;
  },
): Promise<{ id: string; state: ConversationKept; added: number }> {
  const { messages } = input;
  const beginning = createHash("sha256")
    .update(`${messages[0]!.by}:${messages[0]!.text}`)
    .digest("hex");
  return withPostgresTransaction(db, async (client) => {
    // One at a time: two copies sent together would be kept twice.
    await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
      `${input.vaultId}:${input.session ?? beginning}`,
    ]);
    const session = input.session ?? null;
    const { rows } = await client.query<{
      id: string;
      messages: Message[];
      session: string | null;
    }>(
      `select e.id,e.messages,e.session from history_conversations e
        where e.vault_id=$2 and e.principal_id in ${FAMILY}
          and (e.session=$4
               or e.beginning=$3 and (e.session is null or $4::text is null))
        order by (e.session=$4) desc nulls last,e.updated_at desc limit 50`,
      [input.principalId, input.vaultId, beginning, session],
    );
    // Asked to be shared, it is; keeping it to oneself again is said apart.
    const share = async (id: string) => {
      if (input.visibility === "TEAM")
        await client.query(
          "update history_conversations set visibility='TEAM' where id=$1",
          [id],
        );
    };
    for (const known of rows) {
      // The same code and another text: somebody went back in it. The one
      // with more said is the later one.
      const same =
        !!session &&
        known.session === session &&
        messages.length >= known.messages.length;
      if (goesOnWith(known.messages, messages)) {
        await share(known.id);
        return { id: known.id, state: "UP_TO_DATE" as const, added: 0 };
      }
      if (!same && !goesOnWith(messages, known.messages)) {
        if (session && known.session === session)
          return { id: known.id, state: "UP_TO_DATE" as const, added: 0 };
        continue;
      }
      await client.query(
        `update history_conversations
            set messages=$2::jsonb,beginning=$3,session=coalesce(session,$4),
                updated_at=now()
          where id=$1`,
        [known.id, JSON.stringify(messages), beginning, session],
      );
      await share(known.id);
      return {
        id: known.id,
        state: "UPDATED" as const,
        added: messages.length - known.messages.length,
      };
    }
    const kept = await client.query<{ id: string }>(
      `insert into history_conversations(
         space_id,vault_id,principal_id,title,messages,visibility,beginning,
         session)
       values($1,$2,$3,$4,$5::jsonb,$6,$7,$8) returning id`,
      [
        input.spaceId,
        input.vaultId,
        input.principalId,
        input.title,
        JSON.stringify(messages),
        input.visibility,
        beginning,
        session,
      ],
    );
    return {
      id: kept.rows[0]!.id,
      state: "NEW" as const,
      added: messages.length,
    };
  });
}

export async function listHistoryConversations(
  db: Postgres,
  reader: HistoryReader,
  input: {
    vaultId?: string | undefined;
    /** Words of its title or of what was said. */
    q?: string | undefined;
    before?: string | undefined;
    limit: number;
  },
): Promise<HistoryConversationSummary[]> {
  const { rows } = await db.pool.query<HistoryConversationSummary>(
    `select ${CONVERSATION} from history_conversations e ${PEOPLE}
      where ${mayRead(reader)} and ($3::uuid is null or e.vault_id=$3)
        and ($5::timestamptz is null or e.updated_at<$5)
        and not exists(select 1 from unnest($6::text[]) word
              where position(word in lower(e.title))=0
                and position(word in lower(e.messages::text))=0)
      order by e.updated_at desc,e.id limit $4`,
    [
      reader.principalId,
      reader.vaultIds,
      input.vaultId ?? null,
      input.limit,
      input.before ?? null,
      (input.q ?? "").toLowerCase().split(/\s+/u).filter(Boolean),
    ],
  );
  return rows;
}

export async function readHistoryConversation(
  db: Postgres,
  reader: HistoryReader,
  id: string,
): Promise<HistoryConversation | null> {
  const { rows } = await db.pool.query<HistoryConversation>(
    `select ${CONVERSATION},e.messages from history_conversations e ${PEOPLE}
      where ${mayRead(reader)} and e.id=$3`,
    [reader.principalId, reader.vaultIds, id],
  );
  return rows[0] ?? null;
}

/** Sharing or forgetting a conversation is of the person who had it. */
export async function shareHistoryConversation(
  db: Postgres,
  input: { id: string; principalId: string; visibility: "ME" | "TEAM" },
): Promise<boolean> {
  const done = await db.pool.query(
    `update history_conversations set visibility=$3
      where id=$2 and principal_id in (
        select id from principals where id=$1 or parent_principal_id=$1)`,
    [input.principalId, input.id, input.visibility],
  );
  return Boolean(done.rowCount);
}

export async function deleteHistoryConversation(
  db: Postgres,
  input: { id: string; principalId: string; administers: readonly string[] },
): Promise<boolean> {
  const gone = await db.pool.query(
    `delete from history_conversations where id=$2 and (principal_id in (
       select id from principals where id=$1 or parent_principal_id=$1)
       or visibility='TEAM' and vault_id=any($3::uuid[]))`,
    [input.principalId, input.id, input.administers],
  );
  return Boolean(gone.rowCount);
}

/** Closes the proposals that came back to be changed: another one is made. */
export async function replaceReturnedProposals(
  db: Postgres,
  input: {
    entryId: string;
    decisions: readonly number[];
    kind: "decision" | "policy";
    by: string;
  },
): Promise<void> {
  await db.pool.query(
    `update reviews r set status='REJECTED',updated_at=now(),
            decision_reason=concat_ws(E'\\n',r.decision_reason,'→ '||$4::text)
      where r.status='CHANGES_REQUESTED' and r.id<>$4::uuid
        and exists(select 1 from history_proposals h
              where h.review_id=r.id and h.entry_id=$1
                and h.kind=$3 and h.decision=any($2::int[]))`,
    [input.entryId, [...input.decisions], input.kind, input.by],
  );
}

export async function noteHistoryProposal(
  db: Postgres,
  input: {
    reviewId: string;
    entryId: string;
    decisions: readonly number[];
    kind: "decision" | "policy";
    evaluation: Evaluation;
  },
): Promise<void> {
  await db.pool.query(
    `insert into history_proposals(review_id,entry_id,decision,kind,evaluation)
     select $1,$2,decision,$4,$5::jsonb from unnest($3::int[]) decision`,
    [
      input.reviewId,
      input.entryId,
      [...new Set(input.decisions)],
      input.kind,
      JSON.stringify(input.evaluation),
    ],
  );
}

export async function readVaultSpace(
  db: Postgres,
  vaultId: string,
): Promise<string | null> {
  const { rows } = await db.pool.query<{ space_id: string }>(
    "select space_id from vaults where id=$1",
    [vaultId],
  );
  return rows[0]?.space_id ?? null;
}

export interface HistoryNews {
  since: Date;
  until: Date;
  /** What became approved knowledge, with the document as it is now. */
  approved: Array<{
    reviewId: string;
    summary: string;
    author: string | null;
    approvedAt: Date;
    documents: Array<{
      id: string | null;
      path: string;
      title: string;
      type: string | null;
      start: string;
      inForce: boolean | null;
      /** The titles of what is no longer in force because of it. */
      replaces: string[];
    }>;
  }>;
  /** What others wrote in the history, or corrected. */
  entries: HistoryEntrySummary[];
  /** The rules and decisions there are, whether they are new or not. */
  inForce: Array<{ id: string; title: string; type: string; path: string }>;
  firstTime: boolean;
  /** What stopped holding: undone, or taken out of the base. */
  withdrawn: Array<{ title: string; path: string; type: string | null }>;
  /** Proposals of this person that somebody asked to change. */
  toCorrect: Array<{
    entryId: string;
    reviewId: string;
    title: string;
    reason: string | null;
  }>;
  /** There is more after `until`: ask again. */
  more: boolean;
  /** Approved just now and not readable yet: ask again in a moment. */
  onItsWay: number;
}

/** A short list: whoever wants the rest looks for it. */
const RULES_SHOWN = 60;

/** What is approved can be read well before this. */
const INDEXING_MS = 10 * 60_000;

/** The person, whichever of their assistants asks. */
const PERSON = `(select coalesce(parent_principal_id,id) from principals
  where id=$1)`;

/**
 * To the millisecond, as a client gives it back: with more, what was the last
 * of a list would be the first of the next.
 */
const moment = (of: string) => `date_trunc('milliseconds',${of}.updated_at)`;

/** What is new in a base since its reader was last up to date. */
export async function readHistoryNews(
  db: Postgres,
  reader: HistoryReader,
  input: { vaultId: string; since?: string | undefined; limit: number },
): Promise<HistoryNews> {
  const { rows } = await db.pool.query<{
    since: Date;
    until: Date;
    first: boolean;
  }>(
    `select $3::timestamptz is null and not exists(
              select 1 from history_news_seen
               where principal_id=${PERSON} and vault_id=$2) first,
            coalesce($3::timestamptz,(
              select seen_until from history_news_seen
               where principal_id=${PERSON} and vault_id=$2),
              now()-interval '14 days') since, now() until`,
    [reader.principalId, input.vaultId, input.since ?? null],
  );
  const { since, until, first } = rows[0]!;
  const [inForce, approved, entries, withdrawn, toCorrect] = await Promise.all([
    db.pool.query<HistoryNews["inForce"][number]>(
      `select id,title,type,path from knowledge_documents
            where vault_id=$1 and lifecycle in ('ACTIVE','DISPUTED')
              and type in ('decision','policy','rule','standard','guideline')
            order by type,title limit ${RULES_SHOWN + 1}`,
      [input.vaultId],
    ),
    db.pool.query<HistoryNews["approved"][number]>(
      `select r.id "reviewId",coalesce(r.impact_manifest->>'summary','') summary,
              u.display_name author,r.updated_at "approvedAt",
              coalesce((select jsonb_agg(jsonb_build_object(
                  'id',d.id,'path',change->>'path',
                  'title',coalesce(d.title,change->>'path'),'type',d.type,
                  'inForce',d.lifecycle in ('ACTIVE','DISPUTED'),
                  'replaces',coalesce((select jsonb_agg(old.title order by old.title)
                     from knowledge_relations l
                     join knowledge_documents old on old.id=l.to_document_id
                    where l.from_document_id=d.id
                      and l.relation_type='supersedes'),'[]'::jsonb),
                  'start',left(coalesce(
                    -- Of what was read from a file, what it says and not its card.
                    nullif(split_part(d.body_cache,E'\\n## Machine extract\\n',2),''),
                    d.body_cache,change->>'content',''),1200)))
                from jsonb_array_elements(case
                  when jsonb_typeof(r.impact_manifest->'proposedChanges')='array'
                  then r.impact_manifest->'proposedChanges' else '[]' end) change
                left join knowledge_documents d
                  -- What is published is kept under managed/.
                  on d.vault_id=r.vault_id
                 and d.path in (change->>'path','managed/'||(change->>'path'))),
                '[]'::jsonb) documents
         from reviews r left join users u on u.id=r.author_id
        where r.vault_id=$1 and r.status='APPROVED'
          and ${moment("r")}>$2 and ${moment("r")}<=$3
        order by ${moment("r")} fetch first $4 rows with ties`,
      [input.vaultId, since, until, input.limit + 1],
    ),
    db.pool.query<HistoryEntrySummary>(
      `select ${SUMMARY} from history_entries e ${PEOPLE}
        where ${mayRead(reader)} and e.vault_id=$3
          and e.principal_id not in ${FAMILY}
          and ${moment("e")}>$4 and ${moment("e")}<=$5
        order by ${moment("e")} fetch first $6 rows with ties`,
      [
        reader.principalId,
        reader.vaultIds,
        input.vaultId,
        since,
        until,
        input.limit + 1,
      ],
    ),
    db.pool.query<HistoryNews["withdrawn"][number]>(
      `select distinct d.title,d.path,d.type from knowledge_documents d
        where d.vault_id=$1 and d.lifecycle not in ('ACTIVE','DISPUTED','SUPERSEDED')
          and (d.updated_at>$2 and d.updated_at<=$3
               or exists(select 1 from reviews r,
                    jsonb_array_elements(case
                      when jsonb_typeof(r.impact_manifest->'proposedChanges')='array'
                      then r.impact_manifest->'proposedChanges' else '[]' end) c
                   where r.vault_id=$1 and r.status='ROLLED_BACK'
                     and r.updated_at>$2 and r.updated_at<=$3
                     and d.path in (c->>'path','managed/'||(c->>'path'))))
        order by d.title limit 50`,
      [input.vaultId, since, until],
    ),
    db.pool.query<HistoryNews["toCorrect"][number]>(
      `select distinct on (r.id) e.id "entryId",r.id "reviewId",e.title,
              r.decision_reason reason
         from history_proposals h join reviews r on r.id=h.review_id
         join history_entries e on e.id=h.entry_id
        where e.vault_id=$2 and r.status='CHANGES_REQUESTED'
          and e.principal_id in ${FAMILY}
        order by r.id limit 20`,
      [reader.principalId, input.vaultId],
    ),
  ]);
  // Only what is given counts as read: the rest comes the next time.
  const cut = [
    ...(approved.rows.length > input.limit
      ? [approved.rows[input.limit - 1]!.approvedAt]
      : []),
    ...(entries.rows.length > input.limit
      ? [entries.rows[input.limit - 1]!.updatedAt]
      : []),
  ].map((at) => at.getTime());
  // Approved a moment ago and still on its way to the index: it is news the
  // next time, so nobody is up to date beyond it yet.
  const onItsWay = approved.rows.filter(
    ({ approvedAt, documents }) =>
      until.getTime() - approvedAt.getTime() < INDEXING_MS &&
      documents.some(({ id }) => !id),
  );
  const seen = Math.min(
    until.getTime(),
    ...cut,
    ...onItsWay.map(({ approvedAt }) => approvedAt.getTime() - 1),
  );
  return {
    since,
    until: new Date(seen),
    approved: approved.rows.flatMap((one) => {
      // What was approved and replaced since is no news.
      const documents = one.documents.filter(({ inForce }) => inForce);
      return one.approvedAt.getTime() <= seen && documents.length
        ? [{ ...one, documents }]
        : [];
    }),
    entries: entries.rows.filter(
      ({ updatedAt }) => updatedAt.getTime() <= seen,
    ),
    inForce: inForce.rows,
    withdrawn: withdrawn.rows,
    toCorrect: toCorrect.rows,
    more: cut.length > 0,
    firstTime: first,
    onItsWay: onItsWay.length,
  };
}

/** Notes that a person is up to date until a moment; it never goes back. */
export async function noteHistoryNewsSeen(
  db: Postgres,
  input: { principalId: string; vaultId: string; until: string },
): Promise<void> {
  await db.pool.query(
    `insert into history_news_seen(principal_id,vault_id,seen_until)
     values(${PERSON},$2,least($3::timestamptz,now()))
     on conflict(principal_id,vault_id) do update
       set seen_until=greatest(history_news_seen.seen_until,excluded.seen_until)`,
    [input.principalId, input.vaultId, input.until],
  );
}

/** What a proposal needs of the approved documents it speaks of. */
export async function readDocumentsToChange(
  db: Postgres,
  input: { vaultId: string; ids: readonly string[] },
): Promise<
  Array<{
    id: string;
    path: string;
    externalId: string | null;
    title: string;
    type: string;
    layer: string | null;
    frontmatter: Record<string, unknown>;
  }>
> {
  const { rows } = await db.pool.query(
    `select id,path,external_id "externalId",title,type,layer,
            coalesce(frontmatter,'{}'::jsonb) frontmatter
       from knowledge_documents where vault_id=$1 and id=any($2::uuid[])`,
    [input.vaultId, input.ids],
  );
  return rows as never;
}
