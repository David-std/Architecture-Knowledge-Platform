import { z } from "zod";

const Id = z.string().guid();

/**
 * The base a list is asked for: null for all of them, undefined when what
 * was asked is not the identifier of any.
 */
export function wantedVault(query: unknown): string | null | undefined {
  const value = (query as { vaultId?: unknown } | null)?.vaultId;
  if (value === undefined || value === "") return null;
  const parsed = Id.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
