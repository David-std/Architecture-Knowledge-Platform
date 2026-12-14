import { akpRaw } from "../../../../../../../lib/api";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const PASS_THROUGH = [
  "content-type",
  "content-length",
  "content-disposition",
  "content-security-policy",
  "x-content-type-options",
  "x-akp-page-count",
  "x-akp-source-sha256",
];

/**
 * Same-origin PNG of one page of a source, fetched as the signed-in person,
 * so the viewer can draw a highlighted region over it. The API checks access
 * and has the extractor render the page; its safety headers pass through.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; page: string }> },
) {
  const { id, page } = await params;
  const number = Number(page);
  if (!UUID.test(id) || !Number.isInteger(number) || number < 1)
    return new Response(null, { status: 404 });
  const upstream = await akpRaw(
    `/v1/sources/${encodeURIComponent(id)}/pages/${number}/image`,
  );
  if (!upstream.ok || !upstream.body)
    return new Response(null, {
      status: [410, 415, 503].includes(upstream.status) ? upstream.status : 404,
    });
  const headers = new Headers({ "cache-control": "private, no-store" });
  for (const name of PASS_THROUGH) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { status: 200, headers });
}
