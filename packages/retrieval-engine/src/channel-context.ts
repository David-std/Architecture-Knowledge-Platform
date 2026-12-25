import type { SearchRequest as SearchInput } from "@akp/contracts";
import type { KnowledgeRetrievalScope, Postgres } from "@akp/postgres";
import type { RetrievalExecutionOptions } from "./retrieval-options.js";

/**
 * What every retrieval channel of one request shares: the already resolved
 * SQL scope, the channels the plan, mode, policy and index allow, and the
 * bounded internal candidate pool size.
 */
export interface ChannelContext {
  db: Postgres;
  input: SearchInput;
  options: RetrievalExecutionOptions;
  spaceId: string;
  vaultIds: string[];
  retrievalScope: KnowledgeRetrievalScope;
  channels: ReadonlySet<string>;
  internalCandidateLimit: number;
}

/** How deep unit-level channels read and how many units of one document they keep. */
export interface UnitChannelBounds {
  /** Rows read per unit-channel query before the per-document cap applies. */
  unitChannelFetchLimit: number;
  maxUnitsPerDocument: number | undefined;
}
