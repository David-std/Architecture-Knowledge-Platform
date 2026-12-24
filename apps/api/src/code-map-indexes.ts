import { CodeMapIndex, unpackCodeMap } from "@akp/code-map/server";
import { readCodeMapContent, type Postgres } from "@akp/postgres";

/** Maps are large in memory; the ones in use now are enough. */
const MAPS_IN_MEMORY = 3;
const memories = new WeakMap<Postgres, Map<string, Promise<CodeMapIndex>>>();

async function load(db: Postgres, mapId: string): Promise<CodeMapIndex> {
  const content = await readCodeMapContent(db, mapId);
  if (!content) throw new Error("CODE_MAP_NOT_FOUND");
  const map = await unpackCodeMap(content);
  if ("refused" in map) throw new Error("CODE_MAP_UNREADABLE");
  return new CodeMapIndex(map);
}

/** A map ready to answer. Its caller has checked who may read it. */
export function codeMapIndex(
  db: Postgres,
  mapId: string,
): Promise<CodeMapIndex> {
  const memory = memories.get(db) ?? new Map<string, Promise<CodeMapIndex>>();
  memories.set(db, memory);
  const index = memory.get(mapId) ?? load(db, mapId);
  memory.delete(mapId);
  memory.set(mapId, index);
  index.catch(() => memory.delete(mapId));
  for (const oldest of memory.keys()) {
    if (memory.size <= MAPS_IN_MEMORY) break;
    memory.delete(oldest);
  }
  return index;
}
