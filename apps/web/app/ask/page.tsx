import { t } from "../../lib/i18n";
import Link from "next/link";
import { InBase } from "../components/base-menu";
import { akpOptional, akpVaults } from "../../lib/api";
import type { VaultOption } from "../../lib/vault-scope";
import { keptQuestion } from "../../lib/ask-server";
import { timeAgo } from "../../lib/labels";
import { KeptQuestions } from "./kept-questions";
import { Empty, Notice, PageHeader } from "../components/ui";
import { AskPanel, type Topic } from "./ask-panel";

export default async function AskPage({
  searchParams,
}: {
  searchParams: Promise<{
    vaultId?: string;
    pregunta?: string;
    consulta?: string;
    /** The history: whose, and with which words. */
    by?: string;
    buscar?: string;
  }>;
}) {
  const { vaultId, pregunta, consulta, by, buscar } = await searchParams;
  const { vaults } = await akpVaults<VaultOption>();
  const kept = consulta ? await keptQuestion(consulta) : null;
  const connected = await akpOptional<{
    connections: Array<{
      kind: string;
      clientName: string;
      allowedActions: string[];
      vaultIds: string[] | null;
      lastUsedAt: string | null;
      expiresAt: string;
      revokedAt: string | null;
    }>;
  }>("/v1/connections");
  /** Those that could write the answer of a base that leaves it to them. */
  const assistants = (connected?.connections ?? [])
    .filter(
      (one) =>
        one.kind === "AGENT" &&
        !one.revokedAt &&
        Date.parse(one.expiresAt) > Date.now() &&
        one.allowedActions.includes("model:serve"),
    )
    .map(({ clientName, vaultIds, lastUsedAt }) => ({
      name: clientName,
      vaultIds,
      used: lastUsedAt ? timeAgo(lastUsedAt) : null,
    }));
  // Which bases leave their answers to the assistant of whoever asks.
  const spaces = [...new Set(vaults.map(({ space_id }) => space_id))];
  const left = new Set(
    (
      await Promise.all(
        spaces.map(async (space) => {
          const roles = await akpOptional<{
            roles: Array<{
              role: string;
              setting: { providerKind: string } | null;
            }>;
            deployment: { answerWriter: { id: string } | null };
          }>(`/v1/spaces/${encodeURIComponent(space)}/model-roles`);
          const chosen = roles?.roles.find(
            ({ role }) => role === "ANSWER_WRITER",
          )?.setting;
          return (
            chosen
              ? chosen.providerKind === "ASSISTANT"
              : roles?.deployment.answerWriter?.id.startsWith("assistant-")
          )
            ? space
            : null;
        }),
      )
    ).filter((space) => space !== null),
  );
  const topics = Object.fromEntries(
    await Promise.all(
      vaults.slice(0, 12).map(async (vault) => {
        const list = await akpOptional<{
          total: number;
          documents: Array<Topic & { media_type?: string | null }>;
        }>(`/v1/vaults/${encodeURIComponent(vault.id)}/documents?limit=6`);
        return [
          vault.id,
          {
            total: list?.total ?? 0,
            documents: (list?.documents ?? []).map(
              ({ title, type, media_type }) => ({
                title,
                type,
                mediaType: media_type,
              }),
            ),
          },
        ] as const;
      }),
    ),
  );
  return (
    <main>
      <PageHeader
        title={t("Preguntar")}
        help={t(
          "Cada afirmación de la respuesta cita el pasaje del que sale. Si los documentos no bastan, no se responde.",
        )}
      />
      {vaults.length === 0 ? (
        <Empty
          action={
            <Link className="button" href="/getting-started">
              {t("Ver los primeros pasos")}
            </Link>
          }
        >
          {t(
            "Todavía no tienes acceso a ninguna base de conocimiento. Pídeselo a quien administra el equipo.",
          )}
        </Empty>
      ) : (
        <>
          {consulta && !kept ? (
            <Notice tone="attention" role="alert">
              <p>{t("Esa pregunta ya no está guardada.")}</p>
            </Notice>
          ) : null}
          <InBase id={kept?.vaultId} />
          <AskPanel
            key={kept?.id ?? "new"}
            kept={kept}
            vaults={vaults.map(({ id, name, space_id }) => ({
              id,
              name,
              byAssistant: left.has(space_id),
            }))}
            topics={topics}
            assistants={assistants}
            initialQuestion={(pregunta ?? "").slice(0, 2000)}
            initialVaultId={
              vaults.find(({ id }) => id === (kept?.vaultId ?? vaultId))?.id ??
              vaults[0]!.id
            }
          />
          <KeptQuestions
            by={by}
            words={buscar?.trim().slice(0, 300)}
            names={new Map(vaults.map(({ id, name }) => [id, name]))}
          />
        </>
      )}
    </main>
  );
}
