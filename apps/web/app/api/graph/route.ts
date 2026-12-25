import { akpRaw } from "../../../lib/api";

/**
 * The relations of a base for its drawing, or all of one element. They go
 * from the API to the browser as they are: a big base has megabytes of them.
 */
export async function GET(request: Request) {
  const asked = new URL(request.url).searchParams;
  const query = new URLSearchParams();
  for (const name of ["vaultId", "asOf"]) {
    const value = asked.get(name);
    if (value) query.set(name, value);
  }
  const element = asked.get("element");
  const upstream = await akpRaw(
    `/v1/operator/graph${element ? `/elements/${encodeURIComponent(element)}` : ""}?${query}`,
  );
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      "content-type": "application/json",
      "cache-control": "private, no-store",
    },
  });
}
