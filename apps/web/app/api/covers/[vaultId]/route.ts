import sharp from "sharp";
import { akpRaw } from "../../../../lib/api";
import { sameOrigin } from "../../../../lib/sign-in";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const LARGEST = 15 * 1024 * 1024;
type Params = { params: Promise<{ vaultId: string }> };

/** The uploaded cover of a base, fetched as the signed-in person. */
export async function GET(_request: Request, { params }: Params) {
  const { vaultId } = await params;
  if (!UUID.test(vaultId)) return new Response(null, { status: 404 });
  const upstream = await akpRaw(`/v1/vaults/${vaultId}/cover`);
  if (!upstream.ok) return new Response(null, { status: 404 });
  return new Response(upstream.body, {
    headers: {
      "content-type": upstream.headers.get("content-type") ?? "image/webp",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      // Its address changes with the picture.
      "cache-control": "private, max-age=86400",
    },
  });
}

/**
 * Takes a picture from the person's computer. It is drawn again at the size
 * of a cover: a phone's photo is far bigger, and says where it was taken.
 */
export async function POST(request: Request, { params }: Params) {
  const { vaultId } = await params;
  if (!sameOrigin(request) || !UUID.test(vaultId))
    return new Response(null, { status: 403 });
  if (Number(request.headers.get("content-length") ?? 0) > LARGEST)
    return Response.json({ code: "COVER_TOO_LARGE" }, { status: 413 });
  const file = (await request.formData()).get("image");
  if (!(file instanceof File) || !file.size)
    return Response.json({ code: "COVER_NOT_ACCEPTED" }, { status: 422 });
  if (file.size > LARGEST)
    return Response.json({ code: "COVER_TOO_LARGE" }, { status: 413 });
  const image = await sharp(Buffer.from(await file.arrayBuffer()), {
    limitInputPixels: 60_000_000,
  })
    .rotate()
    .resize({
      width: 1920,
      height: 1080,
      fit: "inside",
      withoutEnlargement: true,
    })
    .webp({ quality: 82 })
    .toBuffer()
    .catch(() => null);
  if (!image)
    return Response.json({ code: "COVER_NOT_ACCEPTED" }, { status: 422 });
  const saved = await akpRaw(`/v1/vaults/${vaultId}/cover`, {
    method: "PUT",
    body: JSON.stringify({ image: image.toString("base64") }),
  });
  return Response.json(await saved.json(), { status: saved.status });
}
