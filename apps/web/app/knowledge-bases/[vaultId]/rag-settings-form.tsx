"use client";
import { localized, t } from "../../../lib/i18n";

import { Help } from "../../components/help";
import {
  localModelFrom,
  localModelValue,
  type LocalModel,
} from "../../../lib/settings";
import { useState } from "react";
import { Notice, Status } from "../../components/ui";
import {
  PROFILE_IDS,
  RAG_PROFILES,
  activeProfile,
  applyProfile,
  deploymentValue,
  draftFromSettings,
  settingsFromDraft,
  type RagDraft,
  type RagField,
  type RagNumberField,
} from "../../../lib/rag-settings";
import {
  HYBRID_CHANNELS,
  HYBRID_CHANNEL_LABELS,
  overviewStateText,
  type HybridChannel,
  type RetrievalSettingsView,
} from "../../../lib/settings";
import { saveRetrievalSettings } from "./actions";
import { NumberField, SelectField, type Option } from "./rag-fields";
import { SettingsTestPanel } from "./settings-test-panel";

const TRUST_OPTIONS: readonly Option[] = localized(() => [
  ["UNVERIFIED", t("Cualquier documento, también sin verificar")],
  ["MACHINE_SUPPORTED", t("Al menos respaldado por máquina")],
  ["HUMAN_REVIEWED", t("Solo revisados por una persona")],
  ["ATTESTED", t("Solo atestiguados")],
]);

const CHANNEL_HELP: Record<HybridChannel, string> = localized(() => ({
  exact: t("Códigos, rutas y nombres que coinciden letra por letra."),
  lexical: t("Súbelo si tus preguntas usan las mismas palabras que el texto."),
  vector: t("Súbelo si se pregunta con palabras distintas a las del texto."),
}));

const EMBEDDING_FIELDS = [
  "embeddingModel",
  "embeddingDigest",
  "embeddingBaseUrl",
  "embeddingDimensions",
] as const;

const PARTS = localized(
  () =>
    [
      ["ajustes-partida", t("Punto de partida")],
      ["ajustes-significado", t("Por significado")],
      ["ajustes-busqueda", t("Búsqueda")],
      ["ajustes-grafo", t("Grafo (beta)")],
      ["ajustes-orden", t("Orden")],
      ["ajustes-comprobacion", t("Comprobación")],
      ["ajustes-respuesta", t("Respuesta")],
      ["ajustes-confianza", t("Confianza")],
    ] as const,
);
type Part = (typeof PARTS)[number][0];

export interface RagSettingsFormProps extends RetrievalSettingsView {
  vaultId: string;
  /** Whether the space lets a hosted model read its texts. */
  hostedAllowed: boolean;
  /** Models on the servers of this machine that a base may choose. */
  installed: readonly LocalModel[];
}

/**
 * Every per-knowledge-base RAG setting in pipeline order. A profile fills
 * the fields and each stays editable; nothing changes until it is saved, and
 * the test panel compares the edited values with the saved ones.
 */
export function RagSettingsForm({
  vaultId,
  settings,
  capabilities,
  indexedEmbedding,
  entityGraph,
  overview,
  hostedAllowed,
  installed,
}: RagSettingsFormProps) {
  const saved = draftFromSettings(settings);
  const [draft, setDraft] = useState<RagDraft>(saved);
  const [part, setPart] = useState<Part>("ajustes-partida");
  const fallbackCandidates = capabilities.deploymentRerankCandidates ?? 4;
  const { settings: edited, errors } = settingsFromDraft(
    draft,
    fallbackCandidates,
  );
  const invalid = Object.keys(errors).length > 0;
  const changed = (Object.keys(draft) as RagField[]).some(
    (field) => draft[field] !== saved[field],
  );
  const profile = activeProfile(draft, capabilities);
  const { deployment } = capabilities;
  const transform = deployment.queryTransform;

  const set = (field: RagField) => (value: string) =>
    setDraft((current) => ({ ...current, [field]: value }));
  const bind = (field: RagField) => ({
    field,
    value: draft[field],
    error: errors[field],
    onChange: set(field),
  });
  const choice = (
    field: RagField,
    label: string,
    options: readonly Option[],
    help?: string,
    disabled = false,
  ) => (
    <SelectField
      {...bind(field)}
      label={label}
      options={options}
      help={help}
      disabled={disabled}
    />
  );
  const number = (
    field: RagNumberField,
    label: string,
    placeholder: string,
    help?: string,
    disabled = false,
  ) => (
    <NumberField
      key={field}
      {...bind(field)}
      field={field}
      label={label}
      placeholder={placeholder}
      help={help}
      disabled={disabled}
    />
  );

  const ownEmbedding = draft.embeddingProvider === "OLLAMA_LOCAL";
  const embeddingChoices: Option[] = [
    [
      "",
      installed.length ? t("Elige un modelo") : t("No hay ninguno instalado"),
    ],
    ...[
      ...(saved.embeddingDigest &&
      !installed.some((each) => each.modelDigest === saved.embeddingDigest)
        ? [
            {
              model: saved.embeddingModel,
              modelDigest: saved.embeddingDigest,
              baseUrl: saved.embeddingBaseUrl,
            },
          ]
        : []),
      ...installed,
    ].map((each): Option => [localModelValue(each), each.model]),
  ];
  const embeddingPending =
    draft.embeddingProvider !== saved.embeddingProvider ||
    (ownEmbedding &&
      EMBEDDING_FIELDS.some((field) => draft[field] !== saved[field]));

  return (
    <>
      <form action={saveRetrievalSettings} className="kb-settings" noValidate>
        <input type="hidden" name="vaultId" value={vaultId} />
        <input type="hidden" name="settings" value={JSON.stringify(edited)} />

        <div className="settings-fields">
          <fieldset id="ajustes-partida" hidden={part !== "ajustes-partida"}>
            <legend>
              <span className="with-help">
                {t("Punto de partida")}
                <Help about={t("punto de partida")}>
                  {t(
                    "Un perfil rellena los demás apartados y después puedes cambiar cualquiera. No toca el modelo de embeddings, la confianza de las fuentes ni las reglas para agentes. Lo que tarda y acierta cada uno depende de tu servidor, tus modelos y tus documentos: compáralo abajo con preguntas tuyas.",
                  )}
                </Help>
              </span>
            </legend>
            <p role="status">
              {t("Perfil actual:")}{" "}
              <strong>
                {profile === "custom"
                  ? t("Personalizado")
                  : RAG_PROFILES[profile].label}
              </strong>
            </p>
            <div className="profiles">
              {PROFILE_IDS.map((id) => (
                <div
                  key={id}
                  className={profile === id ? "profile is-current" : "profile"}
                >
                  <h3>
                    {RAG_PROFILES[id].label}
                    {profile === id ? (
                      <Status tone="ok">{t("En uso")}</Status>
                    ) : null}
                  </h3>
                  <p id={`perfil-${id}-detalle`}>{RAG_PROFILES[id].summary}</p>
                  <p id={`perfil-${id}-tiempo`}>
                    <strong>{t("Coste:")}</strong> {RAG_PROFILES[id].cost}
                  </p>
                  <button
                    type="button"
                    aria-describedby={`perfil-${id}-detalle perfil-${id}-tiempo`}
                    onClick={() => setDraft((now) => applyProfile(now, id))}
                  >
                    {t`Aplicar ${RAG_PROFILES[id].label}`}
                  </button>
                </div>
              ))}
            </div>
            {capabilities.rerankAvailable ? null : (
              <p className="muted">
                {t(
                  "Este servidor no tiene reordenador: «Máxima precisión» solo cambiará la redacción.",
                )}
              </p>
            )}
          </fieldset>

          <fieldset
            id="ajustes-significado"
            hidden={part !== "ajustes-significado"}
          >
            <legend>
              <span className="with-help">
                {t("Búsqueda por significado")}
                <Help about={t("búsqueda por significado")}>
                  {t(
                    "Un modelo de embeddings convierte cada pasaje en números para encontrar textos que dicen lo mismo con otras palabras.",
                  )}
                </Help>
              </span>
            </legend>
            <p className="muted">
              {indexedEmbedding ? (
                <>
                  {t("Ahora se usa ")}
                  {indexedEmbedding.model} ({indexedEmbedding.dimensions}
                  {t(" dimensiones).")}
                </>
              ) : (
                t("Esta base solo busca por palabras.")
              )}
            </p>
            {choice("embeddingProvider", t("Modelo"), [
              [
                "",
                t`Valor del servidor (${deployment.embedding?.model ?? t("sin configurar")})`,
              ],
              ["OLLAMA_LOCAL", t("Otro modelo local (Ollama)")],
            ])}
            {ownEmbedding ? (
              <>
                <SelectField
                  field="embeddingModel"
                  label={t("Cuál")}
                  value={
                    draft.embeddingDigest
                      ? localModelValue({
                          model: draft.embeddingModel,
                          modelDigest: draft.embeddingDigest,
                          baseUrl: draft.embeddingBaseUrl,
                        })
                      : ""
                  }
                  error={errors.embeddingModel ?? errors.embeddingDigest}
                  help={t(
                    "Los instalados en este servidor. Tiene que ser un modelo de embeddings.",
                  )}
                  options={embeddingChoices}
                  onChange={(value) => {
                    const { model, modelDigest, baseUrl } =
                      localModelFrom(value);
                    setDraft((current) => ({
                      ...current,
                      embeddingModel: model,
                      embeddingDigest: modelDigest,
                      embeddingBaseUrl: baseUrl || current.embeddingBaseUrl,
                    }));
                  }}
                />
                {number(
                  "embeddingDimensions",
                  t("Tamaño de los vectores"),
                  "1024",
                  t("Lo indica la ficha del modelo."),
                )}
              </>
            ) : null}
            {embeddingPending ? (
              <Notice tone="attention" role="status">
                <p>
                  {t(
                    "Cambiar este modelo exige reindexar la base. Al guardar, la búsqueda sigue con el índice actual hasta que pulses «Reindexar esta base» y el nuevo esté completo. La prueba de abajo también usa el índice actual.",
                  )}
                </p>
              </Notice>
            ) : null}
          </fieldset>

          <fieldset id="ajustes-busqueda" hidden={part !== "ajustes-busqueda"}>
            <legend>{t("Búsqueda")}</legend>
            {choice(
              "queryTransform",
              transform?.kind === "DECOMPOSITION"
                ? t("Variantes de la pregunta")
                : t("Traducción de la pregunta"),
              [
                [
                  "",
                  !transform
                    ? t("Valor del servidor (no disponible)")
                    : transform.mode === "ALWAYS"
                      ? t("Valor del servidor (siempre)")
                      : t("Valor del servidor (solo si la original no basta)"),
                ],
                ["ALWAYS", t("Siempre")],
                [
                  "ON_WEAK_RETRIEVAL",
                  t("Solo si la pregunta original no basta"),
                ],
                ["OFF", t("Nunca")],
              ],
              !transform
                ? t(
                    "Este servidor no tiene traductor de preguntas: el valor se guarda, pero no cambia nada.",
                  )
                : [
                    transform.kind === "TRANSLATION"
                      ? t`Busca también con la pregunta traducida (${transform.languages.join(", ")}) por ${transform.model}.`
                      : t("Busca también con variantes de la pregunta."),
                    t(
                      "La respuesta se comprueba siempre contra la pregunta original.",
                    ),
                  ].join(" "),
            )}
            {choice("lexicalRanking", t("Coincidencia de palabras"), [
              [
                "",
                capabilities.deploymentLexicalRanking === "BM25"
                  ? t("Valor del servidor (puntuar por términos)")
                  : t("Valor del servidor (todas las palabras)"),
              ],
              [
                "BM25",
                t(
                  "Puntuar por términos: los raros pesan más y pueden faltar otros",
                ),
              ],
              [
                "ALL_TERMS",
                t("Todas las palabras: el fragmento debe contenerlas"),
              ],
            ])}
            {choice("fusion", t("Cómo se combinan los resultados"), [
              ["", t("Valor del servidor (según los pesos)")],
              ["WEIGHTED_RRF", t("Según los pesos de abajo")],
              ["RRF", t("Sin pesos: todas las búsquedas valen igual")],
            ])}
            <>
              {HYBRID_CHANNELS.map((channel) =>
                number(
                  `weight_${channel}`,
                  t`Peso: ${HYBRID_CHANNEL_LABELS[channel]}`,
                  String(capabilities.deploymentHybrid.weights[channel]),
                  CHANNEL_HELP[channel],
                  draft.fusion === "RRF",
                ),
              )}
            </>
            {choice(
              "adaptiveAlpha",
              t("Ajustar los pesos a cada pregunta"),
              [
                ["", t("Valor del servidor (no)")],
                ["on", t("Sí")],
                ["off", t("No")],
              ],
              t(
                "Con códigos, comillas o cifras pesan más las palabras; en preguntas largas, el significado.",
              ),
              draft.fusion === "RRF",
            )}
            {number(
              "documentLengthPrior",
              t("Corrección de documentos largos"),
              "0.2",
              t(
                "De 0 a 2. Evita que un documento muy largo gane solo por tener más fragmentos; 0 la desactiva.",
              ),
            )}
          </fieldset>

          <fieldset id="ajustes-grafo" hidden={part !== "ajustes-grafo"}>
            <legend>
              <span className="with-help">
                {t("Grafo de entidades (beta)")}
                <Help about={t("grafo de entidades (beta)")}>
                  {t(
                    "Une personas, cosas y conceptos que aparecen en varios documentos. Ayuda sobre todo en preguntas que encadenan varios documentos; en las corrientes puede no cambiar nada. Necesita un modelo en la tarea «Extractor de relaciones», que lee cada documento: la ingesta tarda más.",
                  )}
                </Help>
              </span>
            </legend>
            {choice(
              "entityGraph",
              t("Buscar también por el grafo de entidades"),
              [
                [
                  "",
                  t`Valor del servidor (${deployment.entityGraph ? t("sí") : "no"})`,
                ],
                ["on", t("Sí")],
                ["off", t("No")],
              ],
              t(
                "Parte de las personas, cosas y conceptos que nombran la pregunta y los primeros pasajes, y sigue sus relaciones hasta otros pasajes.",
              ),
            )}
            <p role="status" className="setting-state">
              {entityGraph
                ? t`Grafo construido: ${entityGraph.entities} entidades, ${entityGraph.facts} relaciones y ${entityGraph.mentions} menciones.${
                    entityGraph.current
                      ? ""
                      : t(
                          " Es de un índice anterior: no se usa hasta que se actualice.",
                        )
                  }`
                : t(
                    "Esta base todavía no tiene un grafo de entidades: activarlo no cambia nada por ahora.",
                  )}
            </p>
            <h3>{t("Respuestas de panorama general (beta)")}</h3>
            {choice(
              "overview",
              t("Permitir preguntas de panorama general"),
              [
                ["", t("No (predeterminado)")],
                ["on", t("Sí")],
                ["off", t("No")],
              ],
              t(
                "Para preguntas amplias sobre temas bien conectados. Un modelo escribe un informe breve de cada tema y la respuesta cita siempre los pasajes, nunca el informe. Puede dejar preguntas sin responder y usa más texto del modelo. Cada persona ve solo lo que puede leer.",
              ),
            )}
            <p role="status" className="setting-state">
              {overviewStateText(overview)}
            </p>
          </fieldset>

          <fieldset id="ajustes-orden" hidden={part !== "ajustes-orden"}>
            <legend>{t("Orden de los resultados")}</legend>
            {choice(
              "rerank",
              t("Releer y reordenar los primeros resultados"),
              [
                [
                  "",
                  capabilities.rerankAvailable
                    ? t("Valor del servidor (sí)")
                    : t("Valor del servidor (no disponible)"),
                ],
                ["on", t("Sí")],
                ["off", t("No")],
              ],
              capabilities.rerankAvailable
                ? t(
                    "Un modelo local compara cada candidato con la pregunta. Solo cambia el orden: no encuentra pasajes nuevos.",
                  )
                : t(
                    "Este servidor no tiene reordenador cargado: el valor se guarda, pero no cambia nada.",
                  ),
            )}
            {number(
              "rerankCandidates",
              t("Candidatos que se reordenan"),
              String(fallbackCandidates),
              t`De 1 a ${capabilities.maxRerankCandidates}. Cada uno suma tiempo, mucho más en un servidor sin tarjeta gráfica.`,
              draft.rerank === "off",
            )}
          </fieldset>

          <fieldset
            id="ajustes-comprobacion"
            hidden={part !== "ajustes-comprobacion"}
          >
            <legend>
              <span className="with-help">
                {t("Comprobación de los pasajes")}
                <Help about={t("comprobación de los pasajes")}>
                  {t(
                    "Antes de dar un pasaje por bueno, un modelo Lector lo lee y confirma solo los que responden, citando el texto exacto. Sin Lector lo decide una regla estricta.",
                  )}
                </Help>
              </span>
            </legend>
            {deployment.reader ? null : (
              <p className="muted">
                {t(
                  "Este servidor no usa un modelo Lector: estos valores se guardan, pero no cambian nada.",
                )}
              </p>
            )}
            {number(
              "readPassages",
              t("Pasajes que lee por pregunta"),
              deploymentValue("readPassages", capabilities) ?? "4",
              t`De 1 a 16. Cada pasaje es una llamada al modelo${deployment.reader?.confirmQuote ? t(", o dos porque confirma la cita") : ""}.`,
            )}
            {choice(
              "readerRankingMode",
              t("Usar su veredicto para ordenar"),
              [
                [
                  "",
                  deployment.reader && deployment.reader.rankingMode !== "OFF"
                    ? t("Valor del servidor (sí)")
                    : t("Valor del servidor (no)"),
                ],
                ["OFF", t("No: solo decide qué se admite")],
                ["PROMOTE_CONFIRMED", t("Subir los pasajes que confirma")],
                [
                  "PROMOTE_AND_DEMOTE",
                  t("Subir los que confirma y bajar los que descarta"),
                ],
              ],
              t(
                "Subir los pasajes confirmados ayuda más cuanto mejor es el modelo que los lee.",
              ),
            )}
          </fieldset>

          <fieldset
            id="ajustes-respuesta"
            hidden={part !== "ajustes-respuesta"}
          >
            <legend>{t("Respuesta")}</legend>
            {number(
              "contextPassages",
              t("Pasajes que recibe el redactor"),
              "4",
              t("De 1 a 8."),
            )}
            {number(
              "expandedDocuments",
              t("Documentos ampliados"),
              String(deployment.answer.expandedDocuments),
              t(
                "De 1 a 8. De estos documentos el redactor recibe las secciones cercanas, no solo el pasaje encontrado.",
              ),
            )}
            {number(
              "contextChars",
              t("Texto de los documentos ampliados"),
              String(deployment.answer.contextChars),
              t("En caracteres, de 4000 a 48000, repartidos entre ellos."),
            )}
            {choice(
              "focusedRetry",
              t("Reintentar si no hay respuesta"),
              [
                ["", t("Valor del servidor (sí)")],
                ["on", t("Sí")],
                ["off", t("No")],
              ],
              t(
                "Vuelve a preguntar solo con el documento principal. Cuesta una segunda llamada al modelo.",
              ),
            )}
          </fieldset>

          <fieldset
            id="ajustes-confianza"
            hidden={part !== "ajustes-confianza"}
          >
            <legend>{t("Confianza en las fuentes")}</legend>
            {choice(
              "minimumTrust",
              t("Documentos que puede usar una respuesta"),
              [
                ["", t("Valor del servidor (al menos respaldado por máquina)")],
                ...TRUST_OPTIONS,
              ],
            )}
            {choice(
              "flaggedSources",
              t("Documentos marcados como sospechosos"),
              [
                ["", t("Valor del servidor (citarlos con aviso)")],
                ["WARN", t("Citarlos con aviso")],
                ["EXCLUDE", t("Dejarlos fuera")],
              ],
            )}
            {choice(
              "agentMinimumTrust",
              t("Documentos que puede recibir un agente"),
              [["", t("Sin mínimo propio")], ...TRUST_OPTIONS],
              t(
                "Se aplica en búsqueda, contexto y respuestas. Un agente puede pedir algo más estricto, nunca más laxo. No afecta a las personas.",
              ),
            )}
            {choice(
              "agentFlaggedSources",
              t("Documentos marcados, para agentes"),
              [
                ["", t("Valor del servidor (dejarlos fuera)")],
                ["EXCLUDE", t("Dejarlos fuera")],
                ["WARN", t("Entregarlos con aviso")],
              ],
            )}
          </fieldset>
        </div>
        <aside className="settings-side">
          <nav aria-label={t("Ajustes de esta página")}>
            {PARTS.map(([id, label]) => (
              <button
                type="button"
                key={id}
                aria-current={part === id ? "true" : undefined}
                onClick={() => setPart(id)}
              >
                {label}
              </button>
            ))}
          </nav>
          <div className={changed ? "save-bar is-pending" : "save-bar"}>
            <p role="status">
              {invalid
                ? t("Hay valores no válidos: revisa los campos marcados.")
                : changed
                  ? t("Hay cambios sin guardar.")
                  : t("Sin cambios pendientes.")}
            </p>
            <div className="actions">
              <button
                type="button"
                disabled={!changed}
                onClick={() => setDraft(saved)}
              >
                {t("Descartar cambios")}
              </button>
              <button
                type="submit"
                className="button-primary"
                disabled={!changed || invalid}
              >
                {t("Guardar")}
              </button>
            </div>
          </div>
        </aside>
      </form>
      <SettingsTestPanel
        vaultId={vaultId}
        edited={edited}
        changed={changed}
        invalid={invalid}
        readerDeployed={deployment.reader !== null}
        hostedAllowed={hostedAllowed}
        installed={installed}
      />
    </>
  );
}
