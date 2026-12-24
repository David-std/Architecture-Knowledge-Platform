"use client";
import { t } from "../../lib/i18n";

import {
  byFile,
  byModule,
  fileOfId,
  isSymbolId,
  lastPart,
  moduleTitle,
  parentOf,
  shorten,
  shortenPath,
  symbolMark,
  type FileUse,
  type ImpactAnswer,
  type SymbolBrief,
} from "../../lib/code-map";
import { Icon } from "../components/icons";
import { Empty } from "../components/ui";
import { CodeSearch } from "./code-search";
import { useAnswer } from "./use-answer";

const SHOWN = 14;
const HEIGHT = 56;

/** From what changes outwards: what to review, what is further, the tests. */
export function ImpactView({
  project,
  modules,
  common,
  changing,
  seen,
  onChange,
  onSelect,
}: {
  project: string;
  modules: readonly string[];
  /** What most of the code leans on, to start from. */
  common: readonly SymbolBrief[];
  changing: readonly string[];
  seen: string | null;
  onChange: (changing: string[]) => void;
  onSelect: (id: string) => void;
}) {
  const { data, problem, waiting } = useAnswer<ImpactAnswer>(
    project,
    "impact",
    changing.length ? { ref: changing } : null,
  );
  const impact = changing.length ? data?.impact : undefined;
  const own = new Set(impact?.changed.map(({ file }) => file));
  const columns = impact
    ? [
        {
          title: t("Cambia"),
          files: byFile(
            impact.changed.map(({ file, name, line }) => ({
              file,
              lines: [line],
              within: name,
            })),
          ),
        },
        {
          title: t("Hay que revisar"),
          files: byFile(
            impact.direct.filter(({ file, test }) => !test && !own.has(file)),
          ),
        },
        {
          title: t("Más lejos"),
          files: impact.indirect.map(({ file }) => ({
            file,
            lines: [],
            within: [],
          })),
        },
        {
          title: t("Pruebas que pasar"),
          files: impact.tests.map(({ file }) => ({
            file,
            lines: [],
            within: [],
          })),
        },
      ]
    : [];

  return (
    <div
      className={changing.length ? "code-impact" : "code-impact is-start"}
      aria-busy={waiting}
    >
      <div className="code-changing">
        {changing.length ? (
          <ul aria-label={t("Qué cambia")}>
            {changing.map((id) => (
              <li key={id} title={id}>
                <span>
                  {shorten(
                    isSymbolId(id) ? id.split("#")[1]! : lastPart(id),
                    34,
                  )}
                </span>
                <button
                  type="button"
                  aria-label={t`Quitar ${id}`}
                  onClick={() => onChange(changing.filter((one) => one !== id))}
                >
                  <Icon name="close" size={14} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <CodeSearch
          project={project}
          label={
            changing.length
              ? t("Añadir otro cambio")
              : t("Qué archivo o función vas a cambiar")
          }
          onPick={(id) => onChange([...new Set([...changing, id])])}
        />
      </div>
      {!changing.length && common.length ? (
        <section className="code-common">
          <h3>{t("Lo más usado")}</h3>
          <ul>
            {common.map(({ id, name, kind, file }) => (
              <li key={id}>
                <button type="button" title={id} onClick={() => onChange([id])}>
                  <span className={`code-mark is-${kind}`} aria-hidden="true">
                    {symbolMark(kind)}
                  </span>
                  <strong>{name}</strong>
                  <small>{shortenPath(file, 40)}</small>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {problem ? <Empty>{t("No se pudo leer. Prueba otra vez.")}</Empty> : null}
      {impact?.unknown.length ? (
        <p className="muted" role="status">
          {t("Ya no está en el mapa: ")}
          {impact.unknown.join(", ")}
        </p>
      ) : null}
      {columns.length ? (
        <>
          <Reach counts={columns.map(({ files }) => files.length)} />
          <div className="code-columns">
            {columns.map(({ title, files }) => (
              <section key={title} aria-label={title}>
                <h2>
                  <span>{files.length}</span>
                  {title}
                </h2>
                {files.length ? (
                  <Groups
                    files={files}
                    modules={modules}
                    seen={seen && fileOfId(seen)}
                    onSelect={onSelect}
                  />
                ) : (
                  <p className="muted">{t("Nada")}</p>
                )}
              </section>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

/** How far a change reaches, drawn over its columns. */
function Reach({ counts }: { counts: readonly number[] }) {
  const most = Math.log1p(Math.max(...counts));
  const high = counts.map((count) =>
    count ? 6 + (Math.log1p(count) / most) * (HEIGHT - 6) : 1,
  );
  // The same columns and gaps as the lists below, in hundredths.
  const gap = 2.5;
  const wide = (100 - gap * (counts.length - 1)) / counts.length;
  const edge = (side: 1 | -1) =>
    high.flatMap((height, index) => {
      const x = index * (wide + gap);
      const y = HEIGHT / 2 + (side * height) / 2;
      return [`${x} ${y}`, `${x + wide} ${y}`];
    });
  return (
    <svg
      className="code-reach"
      viewBox={`0 0 100 ${HEIGHT}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path d={`M${[...edge(-1), ...edge(1).reverse()].join("L")}Z`} />
    </svg>
  );
}

function Groups({
  files,
  modules,
  seen,
  onSelect,
}: {
  files: readonly FileUse[];
  modules: readonly string[];
  seen: string | null;
  onSelect: (id: string) => void;
}) {
  const groups = byModule(files, modules);
  const first = new Set(groups.flatMap(({ items }) => items).slice(0, SHOWN));
  const part = (wanted: (file: FileUse) => boolean) =>
    groups
      .map(({ module, items }) => ({
        module,
        total: items.length,
        items: items.filter(wanted),
      }))
      .filter(({ items }) => items.length)
      .map(({ module, total, items }) => (
        <div key={module} className="code-group">
          <h3 title={module}>
            {moduleTitle(module, modules)}
            <span>{total}</span>
          </h3>
          <ul>
            {items.map(({ file, within, lines }) => (
              <li key={file}>
                <button
                  type="button"
                  title={[file, ...within].join("\n")}
                  aria-pressed={file === seen}
                  onClick={() => onSelect(file)}
                >
                  <span>{lastPart(file)}</span>
                  <small>
                    {within.length
                      ? shorten(
                          within.length === 1
                            ? within[0]!
                            : t`${within[0]} y ${within.length - 1} más`,
                          34,
                        )
                      : shortenPath(parentOf(file) || "/", 30)}
                    {within.length === 1 && lines.length === 1
                      ? `, ${t("línea")} ${lines[0]}`
                      : ""}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ));
  return (
    <>
      {part((file) => first.has(file))}
      {files.length > SHOWN ? (
        <details>
          <summary>{t`Ver ${files.length - SHOWN} más`}</summary>
          {part((file) => !first.has(file))}
        </details>
      ) : null}
    </>
  );
}
