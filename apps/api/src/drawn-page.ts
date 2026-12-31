import type { ObjectStore, RawObjectRef } from "@akp/object-store";

/** One page of a stored original as an image that the extractor draws. */
export async function drawnPage(
  store: ObjectStore,
  stored: RawObjectRef,
  source: { sha256: string; mediaType: string; page: number },
  /** Over this many bytes it comes as a JPEG. */
  largestBytes?: number,
): Promise<
  | { image: Buffer; mediaType: string; pageCount: string }
  | { status: number; code: string }
> {
  const chunks: Buffer[] = [];
  for await (const chunk of await store.get(stored))
    chunks.push(Buffer.from(chunk as Uint8Array));
  const form = new FormData();
  form.set(
    "file",
    new Blob([Buffer.concat(chunks)], { type: source.mediaType }),
    "source",
  );
  form.set("expected_sha256", source.sha256);
  form.set("media_type", source.mediaType);
  form.set("page", String(source.page));
  if (largestBytes) form.set("largest_bytes", String(largestBytes));
  let response: Response;
  try {
    response = await fetch(
      `${process.env.AKP_EXTRACTOR_URL ?? "http://127.0.0.1:8090"}/v1/page-image`,
      {
        method: "POST",
        headers: {
          "x-akp-extractor-token":
            process.env.AKP_EXTRACTOR_TOKEN ??
            "local-extractor-development-token",
        },
        body: form,
        signal: AbortSignal.timeout(120_000),
      },
    );
  } catch {
    return { status: 503, code: "PAGE_IMAGE_RENDERER_UNAVAILABLE" };
  }
  if (response.status === 404)
    return { status: 404, code: "PAGE_IMAGE_PAGE_OUT_OF_RANGE" };
  if (!response.ok) return { status: 502, code: "PAGE_IMAGE_RENDER_FAILED" };
  return {
    image: Buffer.from(await response.arrayBuffer()),
    mediaType: response.headers.get("content-type") ?? "image/png",
    pageCount: response.headers.get("x-akp-page-count") ?? "",
  };
}
