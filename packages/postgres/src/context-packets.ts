import type { Postgres } from "./index.js";

/** A persisted ContextPacket with the request that produced it. */
export interface StoredContextPacketRow {
  id: string;
  space_id: string;
  corpus_revision: string;
  packet_hash: string;
  request: unknown;
  packet: unknown;
}

/** A persisted packet together with one of its continuation pages. */
export interface StoredContextContinuationRow extends StoredContextPacketRow {
  handle: string;
  reason: string;
  remaining_tokens: number;
  sections: unknown;
}

/** The current governance state of a document a stored packet cites. */
export interface CurrentContextDocumentRow {
  id: string;
  space_id: string;
  vault_id: string;
  path: string;
  current_revision: string;
  lifecycle: string;
  refresh_status: string;
  trust_tier: string;
  layer: string;
  type: string;
}

/** An unexpired stored packet, or undefined. */
export async function readStoredContextPacket(
  db: Postgres,
  packetId: string,
): Promise<StoredContextPacketRow | undefined> {
  const result = await db.pool.query<StoredContextPacketRow>(
    `
        select id,space_id,corpus_revision,packet_hash,request,packet
          from context_packets
         where id=$1 and (expires_at is null or expires_at > now())
         limit 1
        `,
    [packetId],
  );
  return result.rows[0];
}

/** One continuation page of an unexpired stored packet, or undefined. */
export async function readStoredContextContinuation(
  db: Postgres,
  input: { packetId: string; handle: string },
): Promise<StoredContextContinuationRow | undefined> {
  const result = await db.pool.query<StoredContextContinuationRow>(
    `
        select p.id,p.space_id,p.corpus_revision,p.packet_hash,p.request,p.packet,
               c.handle,c.reason,c.remaining_tokens,c.sections
          from context_packets p
          join context_packet_continuations c on c.packet_id=p.id
         where p.id=$1 and c.handle=$2
           and (p.expires_at is null or p.expires_at > now())
         limit 1
        `,
    [input.packetId, input.handle],
  );
  return result.rows[0];
}

/** The current state of the space's documents among `documentIds`. */
export async function readCurrentContextDocuments(
  db: Postgres,
  input: { spaceId: string; documentIds: readonly string[] },
): Promise<CurrentContextDocumentRow[]> {
  if (input.documentIds.length === 0) return [];
  const result = await db.pool.query<CurrentContextDocumentRow>(
    `
          select id,space_id,vault_id,path,current_revision,lifecycle,
                 refresh_status,trust_tier,layer,type
            from knowledge_documents
           where space_id=$1 and id=any($2::uuid[])
          `,
    [input.spaceId, input.documentIds],
  );
  return result.rows;
}
