import { akpRaw } from "../../../../lib/api";
import { locale } from "../../../../lib/i18n";

/** The whole history of a base, or only what one wrote, as a file. */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const mine = searchParams.get("mine") === "true";
  const upstream = await akpRaw(
    `/v1/history-export?${new URLSearchParams({
      vaultId: searchParams.get("vaultId") ?? "",
      language: locale(),
      ...(mine ? { mine: "true" } : {}),
    })}`,
  );
  if (!upstream.ok) return new Response(null, { status: upstream.status });
  return new Response(upstream.body, {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "content-disposition": `attachment; filename="${locale() === "es" ? "historial" : "history"}.md"`,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}
