import Link from "next/link";
import { revalidatePath } from "next/cache";
import { akp, akpOptional } from "../../lib/api";
import { t } from "../../lib/i18n";
import { timeAgo } from "../../lib/labels";
import { Icon } from "../components/icons";
import { Status, type Tone } from "../components/ui";

interface Asked {
  id: string;
  kind: "ANSWER" | "SEARCH";
  askedBy: { kind: "PERSON" | "AGENT"; name: string };
  changedSince: boolean;
  vaultId: string | null;
  question: string;
  state: "RUNNING" | "WAITING" | "DONE" | "FAILED" | "INTERRUPTED";
  startedAt: string;
}

const STATES = (): Readonly<
  Record<Asked["state"], readonly [label: string, tone: Tone]>
> => ({
  RUNNING: [t("Respondiéndose"), "attention"],
  WAITING: [t("Espera a tu asistente"), "attention"],
  DONE: [t("Terminada"), "ok"],
  FAILED: [t("No se pudo responder"), "critical"],
  INTERRUPTED: [t("Se cortó"), "critical"],
});

async function forget(form: FormData): Promise<void> {
  "use server";
  await akp(
    `/v1/questions/${encodeURIComponent(String(form.get("id") ?? ""))}`,
    { method: "DELETE" },
  ).catch(() => undefined);
  revalidatePath("/ask");
}

/** What the person asked before, to come back to it without asking again. */
export async function KeptQuestions({
  names,
  by,
  words,
}: {
  names: ReadonlyMap<string, string>;
  by?: string | undefined;
  words?: string | undefined;
}) {
  const chosen = by === "PERSON" || by === "AGENT" ? by : undefined;
  const query = new URLSearchParams({
    limit: "30",
    ...(chosen ? { by: chosen } : {}),
    ...(words ? { q: words } : {}),
  });
  const questions =
    (await akpOptional<{ questions: Asked[] }>(`/v1/questions?${query}`))
      ?.questions ?? [];
  if (!questions.length && !chosen && !words)
    return (
      <section className="topics kept-questions" aria-labelledby="ask-kept">
        <h2 id="ask-kept">{t("Historial")}</h2>
        <div className="kept-empty">
          <ul aria-hidden="true">
            {(["ask", "agent", "search"] as const).map((icon) => (
              <li key={icon}>
                <Icon name={icon} size={18} />
                <span />
                <span />
              </li>
            ))}
          </ul>
          <p>
            {t(
              "Aquí verás lo que preguntes y busques, y lo que pregunten tus agentes.",
            )}
          </p>
        </div>
      </section>
    );
  const tab = (id: "PERSON" | "AGENT" | undefined, label: string) => (
    <Link
      href={`/ask?${new URLSearchParams({
        ...(id ? { by: id } : {}),
        ...(words ? { buscar: words } : {}),
      })}#ask-kept`}
      aria-current={chosen === id ? "true" : undefined}
    >
      {label}
    </Link>
  );
  return (
    <section className="topics kept-questions" aria-labelledby="ask-kept">
      <h2 id="ask-kept">{t("Historial")}</h2>
      <div className="kept-bar">
        <nav className="view-switch" aria-label={t("De quién")}>
          {tab(undefined, t("Todo"))}
          {tab("PERSON", t("Mías"))}
          {tab("AGENT", t("De mis agentes"))}
        </nav>
        <form action="/ask" role="search">
          {chosen ? <input type="hidden" name="by" value={chosen} /> : null}
          <input
            type="search"
            name="buscar"
            defaultValue={words}
            aria-label={t("Buscar en el historial")}
            placeholder={t("Buscar en el historial")}
          />
        </form>
      </div>
      {questions.length ? null : (
        <p className="muted">{t("No hay nada con eso en el historial.")}</p>
      )}
      <ul className="rows">
        {questions.map((one) => {
          const [label, tone] = STATES()[one.state];
          return (
            <li key={one.id} className="row">
              <div className="row-main">
                <Link
                  href={
                    one.kind === "SEARCH"
                      ? `/search?${new URLSearchParams({
                          vaultId: one.vaultId ?? "",
                          q: one.question,
                        })}`
                      : `/ask?consulta=${one.id}`
                  }
                >
                  {one.question}
                </Link>
                <p className="row-meta">
                  {one.kind === "SEARCH" ? (
                    <span className="kept-kind">
                      <Icon name="search" size={14} />
                      {t("Búsqueda")}
                    </span>
                  ) : (
                    <Status tone={tone}>{label}</Status>
                  )}
                  {one.askedBy.kind === "AGENT" ? (
                    <span className="kept-kind">
                      <Icon name="agent" size={14} />
                      {one.askedBy.name}
                    </span>
                  ) : null}
                  {one.vaultId ? <span>{names.get(one.vaultId)}</span> : null}
                  <span>{timeAgo(one.startedAt)}</span>
                  {one.changedSince && one.state === "DONE" ? (
                    <span>{t("la base cambió después")}</span>
                  ) : null}
                </p>
              </div>
              <form action={forget}>
                <input type="hidden" name="id" value={one.id} />
                <button
                  type="submit"
                  className="button-quiet"
                  aria-label={t`Olvidar «${one.question}»`}
                >
                  {t("Olvidar")}
                </button>
              </form>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
