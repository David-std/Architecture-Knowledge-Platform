/** The base someone works in, remembered between pages and visits. */
export const CHOSEN_BASE = "akp_base";
export const BASE_CHANGED = "akp:base";
const YEAR = 31_536_000;

/** The chosen one first: pages that need one start from the first there is. */
export function chosenFirst<T extends { id: string }>(
  bases: readonly T[],
  chosen: string | undefined,
): T[] {
  const found = bases.find(({ id }) => id === chosen);
  return found ? [found, ...bases.filter((one) => one !== found)] : [...bases];
}

export function readChosenBase(): string | undefined {
  return document.cookie
    .split("; ")
    .find((one) => one.startsWith(`${CHOSEN_BASE}=`))
    ?.slice(CHOSEN_BASE.length + 1);
}

/** Remembers it, and says so to whoever shows it. */
export function rememberBase(id: string): void {
  if (readChosenBase() === id) return;
  document.cookie = `${CHOSEN_BASE}=${id}; path=/; max-age=${YEAR}; samesite=lax`;
  window.dispatchEvent(new Event(BASE_CHANGED));
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ID = new RegExp(`^${UUID}$`, "iu");
const PAGE = new RegExp(`^/knowledge-bases/(${UUID})`, "iu");

/** The base an address is about, when it says so. */
export function baseOfAddress(
  pathname: string,
  vaultId: string | null,
): string | null {
  if (vaultId && ID.test(vaultId)) return vaultId;
  return PAGE.exec(pathname)?.[1] ?? null;
}

/** The same place for another base; null when it does not name any. */
export function addressFor(
  pathname: string,
  search: string,
  base: string,
): string | null {
  const query = new URLSearchParams(search);
  if (PAGE.test(pathname)) {
    const tab = query.get("tab");
    return `/knowledge-bases/${base}${tab ? `?tab=${encodeURIComponent(tab)}` : ""}`;
  }
  if (!query.has("vaultId")) return null;
  // What was open in the other one is not in this one.
  return `${pathname}?vaultId=${base}`;
}
