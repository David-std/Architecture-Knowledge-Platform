"use client";

import { useState } from "react";
import { Notice, Status } from "../../components/ui";
import {
  PROFILE_IDS,
  RAG_PROFILES,
  READER_LATENCY_NOTE,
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
import { NumberField, SelectField, TextField, type Option } from "./rag-fields";
import { SettingsTestPanel } from "./settings-test-panel";

const TRUST_OPTIONS: readonly Option[] = [
  ["UNVERIFIED", "Cualquier documento, también sin verificar"],
  ["MACHINE_SUPPORTED", "Al menos respaldado por máquina"],
  ["HUMAN_REVIEWED", "Solo revisados por una persona"],
  ["ATTESTED", "Solo atestiguados"],
];

const CHANNEL_HELP: Record<HybridChannel, string> = {
  exact: "Códigos, rutas y nombres que coinciden letra por letra.",
  lexical: "Súbelo si tus preguntas usan las mismas palabras que el texto.",
  vector: "Súbelo si se pregunta con palabras distintas a las del texto.",
};

const EMBEDDING_FIELDS = [
  "embeddingModel",
  "embeddingDigest",
  "embeddingBaseUrl",
  "embeddingDimensions",
] as const;

const STEPS = [
  ["ajustes-partida", "Punto de partida"],
  ["ajustes-significado", "1. Por significado"],
  ["ajustes-busqueda", "2. Búsqueda"],
  ["ajustes-grafo", "3. Grafo (beta)"],
  ["ajustes-orden", "4. Orden"],
  ["ajustes-comprobacion", "5. Comprobación"],
  ["ajustes-respuesta", "6. Respuesta"],
  ["ajustes-confianza", "7. Confianza"],
  ["probar-cambios", "Probar antes de guardar"],
  ["modelos-espacio", "Modelo de cada tarea"],
] as const;

export interface RagSettingsFormProps extends RetrievalSettingsView {
  vaultId: string;
  /** Whether the space lets a hosted model read its texts. */
  hostedAllowed: boolean;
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
}: RagSettingsFormProps) {
  const saved = draftFromSettings(settings);
  const [draft, setDraft] = useState<RagDraft>(saved);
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
          <fieldset id="ajustes-partida">
            <legend>Punto de partida</legend>
            <p className="muted">
              Un perfil rellena los campos de abajo y después puedes cambiar
              cualquiera. No toca el modelo de embeddings, la confianza de las
              fuentes ni las reglas para agentes.
            </p>
            <p role="status">
              Perfil actual:{" "}
              <strong>
                {profile === "custom"
                  ? "Personalizado"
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
                    {profile === id ? <Status tone="ok">En uso</Status> : null}
                  </h3>
                  <p id={`perfil-${id}-detalle`}>{RAG_PROFILES[id].summary}</p>
                  <p id={`perfil-${id}-tiempo`}>
                    <strong>Tiempo:</strong> {RAG_PROFILES[id].latency}
                  </p>
                  <button
                    type="button"
                    aria-describedby={`perfil-${id}-detalle perfil-${id}-tiempo`}
                    onClick={() => setDraft((now) => applyProfile(now, id))}
                  >
                    {`Aplicar ${RAG_PROFILES[id].label}`}
                  </button>
                </div>
              ))}
            </div>
            <p className="muted">
              Tiempos medidos en un equipo sin GPU con una base de 80
              documentos; en el tuyo serán otros.
              {deployment.reader ? ` ${READER_LATENCY_NOTE}` : ""}
              {capabilities.rerankAvailable
                ? ""
                : " Este servidor no tiene reordenador: «Máxima precisión» solo cambiará la redacción."}
            </p>
          </fieldset>

          <fieldset id="ajustes-significado">
            <legend>1. Búsqueda por significado</legend>
            <p className="muted">
              Un modelo de embeddings convierte cada pasaje en números para
              encontrar textos que dicen lo mismo con otras palabras.{" "}
              {indexedEmbedding ? (
                <>
                  Ahora se usa {indexedEmbedding.model} (
                  {indexedEmbedding.dimensions} dimensiones).
                </>
              ) : (
                "Ahora esta base no la tiene: solo se busca por palabras."
              )}
            </p>
            {choice("embeddingProvider", "Modelo", [
              [
                "",
                `Valor del servidor (${deployment.embedding?.model ?? "sin configurar"})`,
              ],
              ["OLLAMA_LOCAL", "Otro modelo local (Ollama)"],
            ])}
            {ownEmbedding ? (
              <>
                <TextField
                  {...bind("embeddingModel")}
                  label="Nombre del modelo"
                  placeholder="bge-m3:latest"
                />
                <TextField
                  {...bind("embeddingDigest")}
                  label="Huella del modelo (digest)"
                  placeholder="64 caracteres"
                  help="Fija la versión exacta del modelo instalado."
                />
                {choice("embeddingBaseUrl", "Servidor local", [
                  ["http://127.0.0.1:11434", "127.0.0.1:11434"],
                  ["http://127.0.0.1:11439", "127.0.0.1:11439"],
                ])}
                {number(
                  "embeddingDimensions",
                  "Tamaño de los vectores",
                  "1024",
                  "Lo indica la ficha del modelo.",
                )}
              </>
            ) : null}
            {embeddingPending ? (
              <Notice tone="attention" role="status">
                <p>
                  Cambiar este modelo exige reindexar la base. Al guardar, la
                  búsqueda sigue con el índice actual hasta que pulses
                  «Reindexar esta base» y el nuevo esté completo. La prueba de
                  abajo también usa el índice actual.
                </p>
              </Notice>
            ) : null}
          </fieldset>

          <fieldset id="ajustes-busqueda">
            <legend>2. Búsqueda</legend>
            {choice(
              "queryTransform",
              transform?.kind === "DECOMPOSITION"
                ? "Variantes de la pregunta"
                : "Traducción de la pregunta",
              [
                [
                  "",
                  !transform
                    ? "Valor del servidor (no disponible)"
                    : transform.mode === "ALWAYS"
                      ? "Valor del servidor (siempre)"
                      : "Valor del servidor (solo si la original no basta)",
                ],
                ["ALWAYS", "Siempre"],
                ["ON_WEAK_RETRIEVAL", "Solo si la pregunta original no basta"],
                ["OFF", "Nunca"],
              ],
              !transform
                ? "Este servidor no tiene traductor de preguntas: el valor se guarda, pero no cambia nada."
                : [
                    transform.kind === "TRANSLATION"
                      ? `Busca también con la pregunta traducida (${transform.languages.join(", ")}) por ${transform.model}.`
                      : "Busca también con variantes de la pregunta.",
                    "La respuesta se comprueba siempre contra la pregunta original.",
                  ].join(" "),
            )}
            {choice("lexicalRanking", "Coincidencia de palabras", [
              [
                "",
                capabilities.deploymentLexicalRanking === "BM25"
                  ? "Valor del servidor (puntuar por términos)"
                  : "Valor del servidor (todas las palabras)",
              ],
              [
                "BM25",
                "Puntuar por términos: los raros pesan más y pueden faltar otros",
              ],
              [
                "ALL_TERMS",
                "Todas las palabras: el fragmento debe contenerlas",
              ],
            ])}
            {choice("fusion", "Cómo se combinan los resultados", [
              ["", "Valor del servidor (según los pesos)"],
              ["WEIGHTED_RRF", "Según los pesos de abajo"],
              ["RRF", "Sin pesos: todas las búsquedas valen igual"],
            ])}
            <>
              {HYBRID_CHANNELS.map((channel) =>
                number(
                  `weight_${channel}`,
                  `Peso: ${HYBRID_CHANNEL_LABELS[channel]}`,
                  String(capabilities.deploymentHybrid.weights[channel]),
                  CHANNEL_HELP[channel],
                  draft.fusion === "RRF",
                ),
              )}
            </>
            {choice(
              "adaptiveAlpha",
              "Ajustar los pesos a cada pregunta",
              [
                ["", "Valor del servidor (no)"],
                ["on", "Sí"],
                ["off", "No"],
              ],
              "Con códigos, comillas o cifras pesan más las palabras; en preguntas largas, el significado.",
              draft.fusion === "RRF",
            )}
            {number(
              "documentLengthPrior",
              "Corrección de documentos largos",
              "0.2",
              "De 0 a 2. Evita que un documento muy largo gane solo por tener más fragmentos; 0 la desactiva.",
            )}
          </fieldset>

          <fieldset id="ajustes-grafo">
            <legend>3. Grafo de entidades (beta)</legend>
            <p className="muted">
              Ya ayuda, de forma modesta, en preguntas que encadenan varios
              documentos, y seguirá mejorando.
            </p>
            {choice(
              "entityGraph",
              "Buscar también por el grafo de entidades",
              [
                [
                  "",
                  `Valor del servidor (${deployment.entityGraph ? "sí" : "no"})`,
                ],
                ["on", "Sí"],
                ["off", "No"],
              ],
              "Parte de las personas, cosas y conceptos que nombran la pregunta y los primeros pasajes, y sigue sus relaciones hasta otros pasajes.",
            )}
            <p role="status" className="setting-state">
              {entityGraph
                ? `Grafo construido: ${entityGraph.entities} entidades, ${entityGraph.facts} relaciones y ${entityGraph.mentions} menciones.${
                    entityGraph.current
                      ? ""
                      : " Es de un índice anterior: no se usa hasta que se actualice."
                  }`
                : "Esta base todavía no tiene un grafo de entidades: activarlo no cambia nada hasta que se apruebe algún documento con relaciones extraídas."}
            </p>
            <details>
              <summary>Qué necesita, cuánto cuesta y qué se ha medido</summary>
              <p className="muted">
                Necesita un modelo en la tarea «Extractor de relaciones», más
                abajo. Ese modelo lee cada documento que se ingiere, así que la
                ingesta tarda más.
              </p>
              <p className="muted">
                Medido con 150 preguntas en inglés que encadenan de dos a cuatro
                textos: entre los diez primeros resultados aparece el 53,8 % de
                los pasajes necesarios, frente al 50,7 % sin el grafo. Sin medir
                en preguntas corrientes, en español ni en si la respuesta final
                acierta más.
              </p>
            </details>
            <h3>Respuestas de panorama general (beta)</h3>
            {choice(
              "overview",
              "Permitir preguntas de panorama general",
              [
                ["", "No (predeterminado)"],
                ["on", "Sí"],
                ["off", "No"],
              ],
              "Agrupa el grafo de entidades en temas y escribe en segundo plano un informe breve de cada uno. En «Preguntar», el modo «Panorama general» responde desde los pasajes que sostienen esos informes y cita siempre esos pasajes, nunca el informe.",
            )}
            <p role="status" className="setting-state">
              {overviewStateText(overview)}
            </p>
            <details>
              <summary>
                Para qué sirve, cuánto cuesta y qué se ha medido
              </summary>
              <p className="muted">
                Sirve para preguntas amplias sobre temas bien conectados de la
                base; para las preguntas habituales usa el modo normal. Medido
                en un corpus público: no respondió 17 de 36 preguntas, sobre
                todo las de entidades poco conectadas; la calidad de las
                respuestas no se evaluó. Coste: una llamada al modelo de la
                tarea «Redactor de temas (beta)» por tema, solo cuando cambia su
                material, y respuestas con unas dos veces más texto de entrada.
                Cada persona ve solo las frases de un informe cuyos pasajes
                puede leer.
              </p>
            </details>
          </fieldset>

          <fieldset id="ajustes-orden">
            <legend>4. Orden de los resultados</legend>
            {choice(
              "rerank",
              "Releer y reordenar los primeros resultados",
              [
                [
                  "",
                  capabilities.rerankAvailable
                    ? "Valor del servidor (sí)"
                    : "Valor del servidor (no disponible)",
                ],
                ["on", "Sí"],
                ["off", "No"],
              ],
              capabilities.rerankAvailable
                ? "Un modelo local compara cada candidato con la pregunta. Solo cambia el orden: no encuentra pasajes nuevos."
                : "Este servidor no tiene reordenador cargado: el valor se guarda, pero no cambia nada.",
            )}
            {number(
              "rerankCandidates",
              "Candidatos que se reordenan",
              String(fallbackCandidates),
              `De 1 a ${capabilities.maxRerankCandidates}. Cada uno suma tiempo: con 20, una búsqueda pasó de 300 s en un equipo sin GPU.`,
              draft.rerank === "off",
            )}
          </fieldset>

          <fieldset id="ajustes-comprobacion">
            <legend>5. Comprobación de los pasajes</legend>
            <p className="muted">
              {deployment.reader
                ? "Un modelo, el Lector, lee los primeros pasajes y confirma solo los que responden, citando el texto exacto."
                : "Este servidor no usa un modelo Lector: una regla estricta decide qué pasajes se confirman. Los valores se guardan, pero no cambian nada."}
            </p>
            {number(
              "readPassages",
              "Pasajes que lee por pregunta",
              deploymentValue("readPassages", capabilities) ?? "4",
              `De 1 a 16. Cada pasaje es una llamada al modelo${deployment.reader?.confirmQuote ? ", o dos porque confirma la cita" : ""}.`,
            )}
            {choice(
              "readerRankingMode",
              "Usar su veredicto para ordenar",
              [
                [
                  "",
                  deployment.reader && deployment.reader.rankingMode !== "OFF"
                    ? "Valor del servidor (sí)"
                    : "Valor del servidor (no)",
                ],
                ["OFF", "No: solo decide qué se admite"],
                ["PROMOTE_CONFIRMED", "Subir los pasajes que confirma"],
                [
                  "PROMOTE_AND_DEMOTE",
                  "Subir los que confirma y bajar los que descarta",
                ],
              ],
              "Medido: con un modelo potente, subir los pasajes confirmados acierta más a la primera; con uno local de 7B la mejora es menor.",
            )}
          </fieldset>

          <fieldset id="ajustes-respuesta">
            <legend>6. Respuesta</legend>
            {number(
              "contextPassages",
              "Pasajes que recibe el redactor",
              "4",
              "De 1 a 8.",
            )}
            {number(
              "expandedDocuments",
              "Documentos ampliados",
              String(deployment.answer.expandedDocuments),
              "De 1 a 8. De estos documentos el redactor recibe las secciones cercanas, no solo el pasaje encontrado.",
            )}
            {number(
              "contextChars",
              "Espacio para los documentos ampliados (caracteres)",
              String(deployment.answer.contextChars),
              "De 4000 a 48000, repartidos entre ellos.",
            )}
            {choice(
              "focusedRetry",
              "Reintentar si no hay respuesta",
              [
                ["", "Valor del servidor (sí)"],
                ["on", "Sí"],
                ["off", "No"],
              ],
              "Vuelve a preguntar solo con el documento principal. Cuesta una segunda llamada al modelo.",
            )}
          </fieldset>

          <fieldset id="ajustes-confianza">
            <legend>7. Confianza en las fuentes</legend>
            {choice("minimumTrust", "Documentos que puede usar una respuesta", [
              ["", "Valor del servidor (al menos respaldado por máquina)"],
              ...TRUST_OPTIONS,
            ])}
            {choice("flaggedSources", "Documentos marcados como sospechosos", [
              ["", "Valor del servidor (citarlos con aviso)"],
              ["WARN", "Citarlos con aviso"],
              ["EXCLUDE", "Dejarlos fuera"],
            ])}
            {choice(
              "agentMinimumTrust",
              "Documentos que puede recibir un agente",
              [["", "Sin mínimo propio"], ...TRUST_OPTIONS],
              "Se aplica en búsqueda, contexto y respuestas. Un agente puede pedir algo más estricto, nunca más laxo. No afecta a las personas.",
            )}
            {choice(
              "agentFlaggedSources",
              "Documentos marcados, para agentes",
              [
                ["", "Valor del servidor (dejarlos fuera)"],
                ["EXCLUDE", "Dejarlos fuera"],
                ["WARN", "Entregarlos con aviso"],
              ],
            )}
          </fieldset>
        </div>
        <aside className="settings-side">
          <nav aria-label="Ajustes de esta página">
            {STEPS.map(([id, label]) => (
              <a key={id} href={`#${id}`}>
                {label}
              </a>
            ))}
          </nav>
          <div className={changed ? "save-bar is-pending" : "save-bar"}>
            <p role="status">
              {invalid
                ? "Hay valores no válidos: revisa los campos marcados."
                : changed
                  ? "Hay cambios sin guardar."
                  : "Sin cambios pendientes."}
            </p>
            <div className="actions">
              <button
                type="button"
                disabled={!changed}
                onClick={() => setDraft(saved)}
              >
                Descartar cambios
              </button>
              <button
                type="submit"
                className="button-primary"
                disabled={!changed || invalid}
              >
                Guardar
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
      />
    </>
  );
}
