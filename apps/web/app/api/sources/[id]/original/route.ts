import { akpRaw } from "../../../../../lib/api";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const PASS_THROUGH = [
  "content-type",
  "content-length",
  "content-disposition",
  "content-security-policy",
  "x-content-type-options",
  "x-akp-source-sha256",
];

/**
 * Same-origin stream of a source's original bytes for the document viewer,
 * fetched as the signed-in person. The API decides what may display inline;
 * its safety headers are passed through unchanged.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!UUID.test(id)) return new Response(null, { status: 404 });
  const upstream = await akpRaw(
    `/v1/sources/${encodeURIComponent(id)}/original`,
  );
  if (!upstream.ok || !upstream.body)
    return new Response(null, { status: upstream.status === 410 ? 410 : 404 });
  const headers = new Headers({ "cache-control": "private, no-store" });
  for (const name of PASS_THROUGH) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { status: 200, headers });
}
