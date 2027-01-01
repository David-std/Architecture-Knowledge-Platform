import { akpRaw } from "../../../../../lib/api";
import { locale } from "../../../../../lib/i18n";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const KINDS: Readonly<Record<string, string>> = {
  entry: "history",
  conversation: "history-conversations",
};

/** An entry or a conversation as a file, to send to somebody. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ kind: string; id: string }> },
) {
  const { kind, id } = await params;
  const route = KINDS[kind];
  if (!route || !UUID.test(id)) return new Response(null, { status: 404 });
  const upstream = await akpRaw(
    `/v1/${route}/${id}/export?language=${locale()}`,
  );
  if (!upstream.ok) return new Response(null, { status: upstream.status });
  const text = await upstream.text();
  const name =
    /^# (.+)$/mu
      .exec(text)?.[1]
      ?.normalize("NFD")
      .replace(/[^A-Za-z0-9]+/gu, "-")
      .replace(/^-|-$/gu, "")
      .slice(0, 60)
      .toLowerCase() || kind;
  return new Response(text, {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "content-disposition": `attachment; filename="${name}.md"`,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}
