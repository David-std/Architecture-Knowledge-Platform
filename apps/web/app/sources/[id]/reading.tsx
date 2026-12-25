"use client";

import { Help } from "../../components/help";
import { useEffect, useRef } from "react";
import { t } from "../../../lib/i18n";
import {
  ROWS_SHOWN,
  titleLevel,
  type ReadBlock,
  type ReadPart,
} from "../../../lib/reading";

const partName = ({ kind, name }: ReadPart) =>
  kind === "slide"
    ? t`Diapositiva ${name}`
    : kind === "sheet"
      ? t`Hoja ${name}`
      : kind === "page"
        ? t`Página ${name}`
        : null;

/**
 * A document that browsers cannot draw, as it was read: its text, its titles
 * and its tables in their place, without the look of the original.
 */
export function Reading({
  parts,
  original,
  selected,
}: {
  parts: readonly ReadPart[];
  original: string;
  /** The fragment chosen in the list, which is marked here. */
  selected: string | null;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selected) return;
    sheet.current
      ?.querySelector(`[data-block="${CSS.escape(selected)}"]`)
      ?.scrollIntoView({ block: "center" });
  }, [selected]);
  return (
    <>
      <div className="reading-bar">
        <span>
          {t("El texto, los títulos y las tablas")} (
          <Help
            about={t("representación visual")}
            words={t("representación visual")}
          >
            {t(
              "No es el documento original: el navegador no sabe dibujar este formato, así que se enseña lo que AKP leyó de él. Faltan su diseño, sus imágenes y sus colores. Para verlo tal cual, descárgalo.",
            )}
          </Help>
          )
        </span>
        <a className="button" href={original}>
          {t("Descargar el original")}
        </a>
      </div>
      <div
        className="reading"
        ref={sheet}
        tabIndex={0}
        role="group"
        aria-label={t("Contenido del documento")}
      >
        {parts.map((part) => (
          <section
            key={part.key}
            className={`reading-part is-${part.kind}`}
            aria-label={partName(part) ?? undefined}
          >
            {partName(part) ? (
              <p className="reading-place">{partName(part)}</p>
            ) : null}
            {part.blocks.map((block, index) => (
              <Block
                key={block.id}
                block={block}
                marked={block.id === selected}
                heads={part.kind === "slide" && index === 0}
              />
            ))}
          </section>
        ))}
      </div>
    </>
  );
}

function Block({
  block,
  marked,
  heads,
}: {
  block: ReadBlock;
  marked: boolean;
  /** The first lines of a slide are its title, whatever they were read as. */
  heads: boolean;
}) {
  const mark = {
    "data-block": block.id,
    ...(marked ? { className: "is-marked" } : {}),
  };
  if (block.rows?.length) {
    const rows = block.rows.slice(0, ROWS_SHOWN);
    return (
      <div {...mark}>
        <div className="reading-table">
          <table>
            {block.headers?.some(Boolean) ? (
              <thead>
                <tr>
                  {block.headers.map((cell, index) => (
                    <th key={index}>{cell}</th>
                  ))}
                </tr>
              </thead>
            ) : null}
            <tbody>
              {rows.map((row, line) => (
                <tr key={line}>
                  {row.map((cell, index) => (
                    <td key={index}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {block.rows.length > rows.length ? (
          <p className="muted">
            {t`Se muestran ${rows.length} de ${block.rows.length} filas.`}
          </p>
        ) : null}
      </div>
    );
  }
  const text = block.text ?? "";
  if (block.kind === "heading") {
    const Title = `h${titleLevel(block)}` as "h3" | "h4" | "h5";
    return <Title {...mark}>{text}</Title>;
  }
  if (block.kind === "list-item")
    return (
      <p {...mark} data-list>
        {text}
      </p>
    );
  if (block.kind === "code" || block.kind === "equation")
    return <pre {...mark}>{text}</pre>;
  const [first = "", ...rest] = text.split("\n");
  if (heads)
    return (
      <div {...mark}>
        <h3>{first}</h3>
        {rest.length ? <p>{rest.join("\n")}</p> : null}
      </div>
    );
  return <p {...mark}>{text}</p>;
}
