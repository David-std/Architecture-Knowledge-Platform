"use server";

import { akpOptional } from "../../../lib/api";
import type { Connection } from "../connections";

/** The connection that was not there when the page was opened, if any. */
export async function newConnection(
  known: readonly string[],
): Promise<{ clientName: string } | null> {
  const answer = await akpOptional<{ connections: Connection[] }>(
    "/v1/connections",
  );
  const found = answer?.connections.find(
    ({ id, revokedAt }) => !revokedAt && !known.includes(id),
  );
  return found ? { clientName: found.clientName } : null;
}
