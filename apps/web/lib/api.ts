import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { CHOSEN_BASE, chosenFirst } from "./chosen-base";

const base = process.env.AKP_API_URL ?? "http://127.0.0.1:8080";

/**
 * Calls the API as the signed-in person (session cookie plus CSRF token on
 * writes). The console has no credential of its own: without a session it
 * sends the browser to sign in. Returns the raw response so binary bodies
 * (uploads, originals) pass through untouched.
 */
export async function akpRaw(
  route: string,
  init?: RequestInit,
): Promise<Response> {
  const cookieStore = await cookies();
  const session = cookieStore.get("akp_session")?.value;
  const csrf = cookieStore.get("akp_csrf")?.value;
  if (!session) {
    redirect("/login");
  }
  const method = String(init?.method ?? "GET").toUpperCase();
  // Who is asking, for the API not to take everybody for this server.
  const from = (await headers()).get("x-forwarded-for");
  const response = await fetch(`${base}${route}`, {
    ...init,
    cache: "no-store",
    headers: {
      // A JSON content type without a body is rejected by the API.
      ...(init?.body !== undefined
        ? { "content-type": "application/json" }
        : {}),
      cookie: `akp_session=${encodeURIComponent(session)}`,
      ...(from ? { "x-forwarded-for": from } : {}),
      ...(!["GET", "HEAD", "OPTIONS"].includes(method) && csrf
        ? { "x-csrf-token": csrf }
        : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (response.status === 401) redirect("/login");
  return response;
}

async function requestAkp<T>(
  route: string,
  init?: RequestInit,
): Promise<{ response: Response; body: T }> {
  const response = await akpRaw(route, init);
  const body = (await response.json()) as T;
  return { response, body };
}

export async function akp<T = Record<string, unknown>>(
  route: string,
  init?: RequestInit,
): Promise<T> {
  const { response, body } = await requestAkp<T>(route, init);
  if (!response.ok)
    throw new Error(`AKP ${response.status}: ${JSON.stringify(body)}`);
  return body;
}

/**
 * Read an operator projection that may legitimately be outside the caller's
 * effective permission/path scope. Authentication failures still redirect and
 * unexpected server failures remain visible; only 403/404 become absence.
 */
export async function akpOptional<T = Record<string, unknown>>(
  route: string,
  init?: RequestInit,
): Promise<T | null> {
  const { response, body } = await requestAkp<T>(route, init);
  if (response.status === 403 || response.status === 404) return null;
  if (!response.ok)
    throw new Error(`AKP ${response.status}: ${JSON.stringify(body)}`);
  return body;
}

/**
 * Reads what a page is about. When it does not exist, or the person may not
 * see it, the page says so; which of the two is never told apart.
 */
export async function akpPage<T = Record<string, unknown>>(
  route: string,
): Promise<T> {
  const { response, body } = await requestAkp<T>(route);
  const code = (body as { code?: unknown } | null)?.code;
  if (
    [403, 404].includes(response.status) ||
    (response.status === 400 && code === "INVALID_IDENTIFIER")
  )
    notFound();
  if (!response.ok)
    throw new Error(`AKP ${response.status}: ${JSON.stringify(body)}`);
  return body;
}

/**
 * The bases the person can read, the one they are working in first: pages
 * that need one start from it. Someone in a new organization has none yet:
 * the API refuses the list, and here that is an empty one.
 */
export async function akpVaults<T extends { id: string }>(): Promise<{
  vaults: T[];
  /** The one in use; absent when nobody chose or it is no longer theirs. */
  chosen?: string;
}> {
  const found = await akpOptional<{ vaults: T[] }>("/v1/vaults");
  const wanted = await chosenBase();
  const vaults = chosenFirst(found?.vaults ?? [], wanted);
  return {
    vaults,
    ...(wanted && vaults[0]?.id === wanted ? { chosen: wanted } : {}),
  };
}

/** The base in use, as this browser remembers it. */
export async function chosenBase(): Promise<string | undefined> {
  return (await cookies()).get(CHOSEN_BASE)?.value;
}
