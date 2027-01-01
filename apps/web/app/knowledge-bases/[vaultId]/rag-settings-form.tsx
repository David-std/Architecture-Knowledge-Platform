"use client";
import { localized, t } from "../../../lib/i18n";

import { Help } from "../../components/help";
import {
  isBgeM3,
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
  CONTEXT_PASSAGES,
  RERANK_CANDIDATES,
  INCLUDED_MODELS,
  deploymentValue,
  draftFromSettings,
  recommendedModel,
  SERVICE,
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
  type SearchServices,
} from "../../../lib/settings";
import { saveRetrievalSettings } from "./actions";
import {
  NumberField,
  SelectField,
  ServiceFields,
  type Option,
} from "./rag-fields";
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
      ["ajustes-grafo", t("Grafo")],
      ["ajustes-orden", t("Orden")],
      ["ajustes-comprobacion", t("Comprobación")],
      ["ajustes-respuesta", t("Respuesta")],
      ["ajustes-confianza", t("Confianza")],
    ] as const,
);
type Part = (typeof PARTS)[number][0];

export interface RagSettingsFormProps extends RetrievalSettingsView {
  vaultId: string;
  opensAt: Part;
  /** Whether the space lets a hosted model read its texts. */
  hostedAllowed: boolean;
  /** Models on the servers of this machine that a base may choose. */
  installed: readonly LocalModel[];
  /** Services that may do a part of the search, with a key. */
  services: SearchServices;
  /** Whether some model says the questions in the other language. */
  translates: boolean;
}

/**
 * Every per-knowledge-base RAG setting in pipeline order. A profile fills
 * the fields and each stays editable; nothing changes until it is saved, and
 * the test panel compares the edited values with the saved ones.
 */
export function RagSettingsForm({
  vaultId,
  opensAt,
  settings,
  capabilities,
  indexedEmbedding,
  entityGraph,
  overview,
  hostedAllowed,
  installed,
  services,
  translates,
  serviceKeys = [],
  keptHere = 0,
}: RagSettingsFormProps) {
  const saved = draftFromSettings(settings);
  const [draft, setDraft] = useState<RagDraft>(saved);
  const [part, setPart] = useState<Part>(opensAt);
  // Apart from the settings: a key goes only to whoever keeps it.
  const [keys, setKeys] = useState({ embedding: "", rerank: "" });
  const fallbackCandidates =
    capabilities.deploymentRerankCandidates ?? RERANK_CANDIDATES;
  const { settings: edited, errors } = settingsFromDraft(
    draft,
    fallbackCandidates,
  );
  const meaning = draft.embeddingProvider === SERVICE;
  const order = draft.rerank === SERVICE;
  const oneKey =
    meaning && order && draft.embeddingService === draft.rerankService;
  const keyOf = (which: "embedding" | "rerank") => {
    const service = draft[`${which}Service`];
    const kept = serviceKeys.some(({ baseUrl }) => baseUrl === service);
    return { value: keys[which], kept, missing: !kept && !keys[which].trim() };
  };
  const lacksKey =
    (meaning && keyOf("embedding").missing) ||
    (order && !oneKey && keyOf("rerank").missing);
  const wrong = Object.keys(errors).length > 0;
  const invalid = wrong || lacksKey;
  const changed =
    (Object.keys(draft) as RagField[]).some(
      (field) => draft[field] !== saved[field],
    ) ||
    (meaning && keys.embedding !== "") ||
    (order && !oneKey && keys.rerank !== "");
  const profile = activeProfile(draft, capabilities);
  const { deployment } = capabilities;
  // What this server cannot do is not offered.
  const profiles = PROFILE_IDS.filter(
    (id) => id !== "precision" || capabilities.rerankAvailable || order,
  );
  const parts = PARTS.filter(
    ([id]) =>
      (id !== "ajustes-orden" ||
        capabilities.rerankAvailable ||
        hostedAllowed ||
        order) &&
      (id !== "ajustes-comprobacion" || deployment.reader),
  );

  const set = (field: RagField) => (value: string) =>
    setDraft((current) => ({ ...current, [field]: value }));
  const bind = (field: RagField) => ({
    field,
    value: draft[field],
    error: errors[field],
    onChange: set(field),
  });
  /** Another model or service, and with it no size of its vectors yet. */
  const chooseService =
    (which: "embedding" | "rerank") => (service: string, model: string) => {
      if (service !== draft[`${which}Service`])
        setKeys((current) => ({ ...current, [which]: "" }));
      setDraft((current) => ({
        ...current,
        [`${which}Service`]: service,
        [`${which}ServiceModel`]: model,
        ...(which === "embedding"
          ? {
              embeddingDimensions:
                service === saved.embeddingService &&
                model === saved.embeddingServiceModel
                  ? saved.embeddingDimensions
                  : "",
            }
          : service === current.rerankService
            ? {}
            : { rerankServiceFormat: "" }),
      }));
    };
  /** Chooses in a list; a service comes with the best of its models. */
  const chooseIn =
    (which: "embedding" | "rerank", field: RagField) => (value: string) => {
      set(field)(value);
      if (value !== SERVICE || draft[`${which}Service`]) return;
      const first =
        // The one that already has a key, when it does this too.
        services[which].find(
          ({ baseUrl }) =>
            which === "rerank" && meaning && baseUrl === draft.embeddingService,
        ) ?? services[which][0];
      if (first) chooseService(which)(first.baseUrl, first.models[0] ?? "");
    };
  const withService = (
    which: "embedding" | "rerank",
    label: string,
  ): Option[] =>
    (hostedAllowed && services[which].length) || draft[`${which}Service`]
      ? [[SERVICE, label]]
      : [];
  /** The first option leaves it as AKP recommends, and says what that is. */
  const recommended = (
    field: RagField,
    options: readonly Option[],
  ): readonly Option[] => {
    const now = deploymentValue(field, capabilities);
    const said = options.find(([value]) => value && value === now)?.[1];
    return options.map((option) =>
      option[0] === ""
        ? ["", said ? t`Recomendado: ${said}` : t("Recomendado")]
        : option,
    );
  };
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
      options={recommended(field, options)}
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

  const better =
    !isBgeM3(indexedEmbedding?.model) &&
    ["", INCLUDED_MODELS[0]?.[0]].includes(draft.embeddingProvider)
      ? installed.find(({ model }) => isBgeM3(model))
      : undefined;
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
    (meaning &&
      (draft.embeddingService !== saved.embeddingService ||
        draft.embeddingServiceModel !== saved.embeddingServiceModel)) ||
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
              {profiles.map((id) => (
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
            {keptHere ? (
              <p role="status" className="setting-state">
                {t`${keptHere} pasajes no salen de aquí porque lo pide su fuente: se encuentran por sus palabras.`}
              </p>
            ) : null}
            <SelectField
              {...bind("embeddingProvider")}
              label={t("Modelo")}
              options={[
                ["", recommendedModel(deployment.embedding?.model)],
                ...INCLUDED_MODELS,
                ["OLLAMA_LOCAL", t("Otro modelo local (Ollama)")],
                ...withService(
                  "embedding",
                  t("Modelo externo, con clave de API"),
                ),
              ]}
              onChange={chooseIn("embedding", "embeddingProvider")}
            />
            {better ? (
              <Notice>
                <p>
                  {t(
                    "Este equipo ya tiene BGE-M3 en Ollama: encuentra más que el modelo pequeño. Preparar la base tarda minutos con tarjeta gráfica y horas sin ella.",
                  )}
                </p>
                <button
                  type="button"
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      embeddingProvider: "OLLAMA_LOCAL",
                      embeddingModel: better.model,
                      embeddingDigest: better.modelDigest,
                      embeddingBaseUrl:
                        better.baseUrl ?? current.embeddingBaseUrl,
                      embeddingDimensions: "1024",
                    }))
                  }
                >
                  {t("Usar BGE-M3")}
                </button>
              </Notice>
            ) : null}
            {meaning ? (
              <ServiceFields
                part="embedding"
                services={services.embedding}
                service={draft.embeddingService}
                model={draft.embeddingServiceModel}
                modelError={errors.embeddingServiceModel}
                help={t(
                  "El texto de cada documento se envía al servicio que elijas.",
                )}
                apiKey={keyOf("embedding")}
                onChoose={chooseService("embedding")}
                onKey={(embedding) =>
                  setKeys((current) => ({ ...current, embedding }))
                }
              />
            ) : null}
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
              t("Buscar también en el otro idioma"),
              [
                ["", t("Recomendado")],
                ["ALWAYS", t("Siempre")],
                [
                  "ON_WEAK_RETRIEVAL",
                  t("Solo si la pregunta original no basta"),
                ],
                ["OFF", t("Nunca")],
              ],
              t(
                "La pregunta se busca en español y en inglés; lo encontrado se comprueba contra la original. Lo hace tu asistente al preguntar, o el modelo elegido en «Traductor de preguntas».",
              ),
            )}
            {!translates && draft.queryTransform !== "OFF" ? (
              <p role="status" className="setting-state">
                {t(
                  "Ahora solo lo hace quien pregunta desde su asistente. Para que valga también al buscar aquí, elige un modelo en «Traductor de preguntas».",
                )}
              </p>
            ) : null}
            {choice("lexicalRanking", t("Coincidencia de palabras"), [
              ["", t("Recomendado")],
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
              ["", t("Recomendado")],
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
                  draft.fusion === "RRF" ||
                    (channel === "vector" && !indexedEmbedding),
                ),
              )}
            </>
            {choice(
              "adaptiveAlpha",
              t("Ajustar los pesos a cada pregunta"),
              [
                ["", t("Recomendado")],
                ["on", t("Sí")],
                ["off", t("No")],
              ],
              t(
                "Con códigos, comillas o cifras pesan más las palabras; en preguntas largas, el significado.",
              ),
              draft.fusion === "RRF" || !indexedEmbedding,
            )}
            {indexedEmbedding ? null : (
              <p role="status" className="setting-state">
                {t(
                  "Esta base solo busca por palabras: no hay peso del significado que repartir.",
                )}
              </p>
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
                {t("Grafo de entidades")}
                <Help about={t("grafo de entidades")}>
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
                ["", t("Recomendado")],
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
            <h3>{t("Respuestas de panorama general")}</h3>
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
            <SelectField
              {...bind("rerank")}
              label={t("Releer y reordenar los primeros resultados")}
              options={recommended("rerank", [
                ["", t("Recomendado")],
                ...(capabilities.rerankAvailable
                  ? [["on", t("Sí")] as const]
                  : []),
                ["off", t("No")],
                ...withService(
                  "rerank",
                  t("Con un modelo externo y clave de API"),
                ),
              ])}
              help={t(
                "Un modelo compara cada candidato con la pregunta. Solo cambia el orden: no encuentra pasajes nuevos.",
              )}
              onChange={chooseIn("rerank", "rerank")}
            />
            {order ? (
              <ServiceFields
                part="rerank"
                services={services.rerank}
                service={draft.rerankService}
                model={draft.rerankServiceModel}
                modelError={errors.rerankServiceModel}
                help={t("Los pasajes se envían al servicio que elijas.")}
                apiKey={oneKey ? null : keyOf("rerank")}
                onChoose={chooseService("rerank")}
                onKey={(rerank) =>
                  setKeys((current) => ({ ...current, rerank }))
                }
              />
            ) : null}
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
                ["", t("Recomendado")],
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
              CONTEXT_PASSAGES,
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
                ["", t("Recomendado")],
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
              [["", t("Recomendado")], ...TRUST_OPTIONS],
            )}
            {choice(
              "flaggedSources",
              t("Documentos marcados como sospechosos"),
              [
                ["", t("Recomendado")],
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
                ["", t("Recomendado")],
                ["EXCLUDE", t("Dejarlos fuera")],
                ["WARN", t("Entregarlos con aviso")],
              ],
            )}
          </fieldset>
        </div>
        <aside className="settings-side">
          <nav aria-label={t("Ajustes de esta página")}>
            {parts.map(([id, label]) => (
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
              {wrong
                ? t("Hay valores no válidos: revisa los campos marcados.")
                : lacksKey
                  ? t("Falta la clave de API del servicio.")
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
