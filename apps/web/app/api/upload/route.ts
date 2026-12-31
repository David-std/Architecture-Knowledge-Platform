import { NextResponse } from "next/server";
import { akpRaw } from "../../../lib/api";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * Same-origin upload from the browser to POST /v1/ingest/upload as the
 * signed-in person. The browser sends the file as the request body; the API
 * checks type, size and permission and answers with the queued job.
 */
export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  try {
    if (!host || new URL(origin ?? "").host !== host)
      return new Response(null, { status: 403 });
  } catch {
    return new Response(null, { status: 403 });
  }
  const url = new URL(request.url);
  const spaceId = url.searchParams.get("spaceId") ?? "";
  const vaultId = url.searchParams.get("vaultId") ?? "";
  const fileName = (url.searchParams.get("fileName") ?? "").slice(0, 255);
  if (!UUID.test(spaceId) || !UUID.test(vaultId) || !fileName)
    return NextResponse.json(
      { code: "INVALID_UPLOAD_REQUEST" },
      { status: 400 },
    );
  const query = new URLSearchParams({
    spaceId,
    vaultId,
    fileName,
    // The same file twice would be two proposals that say the same.
    skipExisting: "true",
  });
  // Optional data boundary for this source; the API validates the values.
  for (const name of ["modelResidency", "costPolicy"]) {
    const value = url.searchParams.get(name);
    if (value) query.set(name, value);
  }
  const body = await request.arrayBuffer();
  const upstream = await akpRaw(`/v1/ingest/upload?${query}`, {
    method: "POST",
    body,
    // No idempotency key: the journal hashes the serialized body, and the raw
    // store is already content-addressed.
    headers: { "content-type": "application/octet-stream" },
  });
  const result = (await upstream.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  return NextResponse.json(result, { status: upstream.status });
}
