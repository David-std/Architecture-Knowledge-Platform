import { akpRaw } from "../../../../lib/api";
import { locale } from "../../../../lib/i18n";
import { sameOrigin } from "../../../../lib/sign-in";

/** The file of a conversation, sent on as it arrives. */
export async function POST(request: Request) {
  if (!sameOrigin(request) || !request.body)
    return new Response(null, { status: 403 });
  const { searchParams } = new URL(request.url);
  const onlyRead = searchParams.get("onlyRead") === "true";
  const query = new URLSearchParams({
    ...(onlyRead ? { onlyRead: "true", language: locale() } : {}),
    vaultId: searchParams.get("vaultId") ?? "",
    title: (searchParams.get("title") ?? "").slice(0, 200),
  });
  const upstream = await akpRaw(`/v1/history-conversations/file?${query}`, {
    method: "POST",
    body: request.body,
    headers: { "content-type": "application/octet-stream" },
    duplex: "half",
  } as RequestInit);
  if (onlyRead && upstream.ok)
    return new Response(upstream.body, {
      headers: {
        "content-type": "text/markdown; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  return Response.json(await upstream.json().catch(() => ({})), {
    status: upstream.status,
  });
}
