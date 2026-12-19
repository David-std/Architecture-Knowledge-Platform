/**
 * Which peers may report the client address in X-Forwarded-For.
 * AKP_TRUST_PROXY: unset → loopback only (the Web console on the same node);
 * "none" → never; otherwise a comma-separated list of addresses, CIDR ranges
 * or the keywords loopback, linklocal and uniquelocal.
 */
export function trustedProxySetting(raw: string | undefined): false | string[] {
  const value = raw?.trim();
  if (!value) return ["loopback"];
  if (value === "none") return false;
  const entries = value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.some((entry) => entry === "true" || entry === "*"))
    throw new Error(
      "AKP_TRUST_PROXY must list trusted proxies; trusting every peer would let any client choose its own address",
    );
  return entries;
}
