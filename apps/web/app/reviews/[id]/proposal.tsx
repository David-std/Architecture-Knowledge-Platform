import { Fragment, type ReactNode } from "react";
import { TechDetails } from "../../components/ui";
import {
  changeCounts,
  inlineParts,
  newDocumentText,
  readDocument,
  type DiffFile,
  type DiffLine,
  type TextBlock,
} from "../../../lib/proposal-text";
import { quantity } from "../../../lib/work-labels";

/** Longer proposals show this much and keep the rest one press away. */
const BLOCKS_AT_FIRST = 60;
const LINES_AT_FIRST = 200;

function Inline({ text }: { text: string }) {
  return inlineParts(text).map((part, index) =>
    part.kind === "code" ? (
      <code key={index}>{part.text}</code>
    ) : part.kind === "strong" ? (
      <strong key={index}>{part.text}</strong>
    ) : (
      <Fragment key={index}>{part.text}</Fragment>
    ),
  );
}

function Block({ block }: { block: TextBlock }): ReactNode {
  switch (block.kind) {
    case "heading": {
      const Heading =
        block.level === 1 ? "h3" : block.level === 2 ? "h4" : "h5";
      return (
        <Heading>
          <Inline text={block.text} />
        </Heading>
      );
    }
    case "list": {
      const List = block.ordered ? "ol" : "ul";
      return (
        <List>
          {block.items.map((item, index) => (
            <li key={index} style={{ marginLeft: item.depth * 20 }}>
              <Inline text={item.text} />
            </li>
          ))}
        </List>
      );
    }
    case "page":
      return <p className="proposal-page">Página {block.text}</p>;
    case "hidden":
      return (
        <p className="proposal-hidden">
          <strong>Comentario que no se verá al publicar:</strong> {block.text}
        </p>
      );
    case "quote":
      return (
        <blockquote>
          <Inline text={block.text} />
        </blockquote>
      );
    case "code":
    case "table":
      return <pre>{block.text}</pre>;
    case "paragraph":
      return (
        <p>
          <Inline text={block.text} />
        </p>
      );
  }
}

function NewDocument({ file }: { file: DiffFile }) {
  const { fields, blocks } = readDocument(newDocumentText(file));
  const rest = blocks.slice(BLOCKS_AT_FIRST);
  return (
    <>
      <div className="proposal-text">
        {blocks.slice(0, BLOCKS_AT_FIRST).map((block, index) => (
          <Block key={index} block={block} />
        ))}
        {rest.length ? (
          <details>
            <summary>Ver el resto del documento</summary>
            {rest.map((block, index) => (
              <Block key={index} block={block} />
            ))}
          </details>
        ) : null}
        {blocks.length ? null : <p>El documento no tiene texto.</p>}
      </div>
      {fields.length ? (
        <details className="tech">
          <summary>Datos de la cabecera ({fields.length})</summary>
          <dl className="facts">
            {fields.map(([name, value], index) => (
              <div key={index} style={{ display: "contents" }}>
                <dt>
                  <code>{name}</code>
                </dt>
                <dd>
                  <code>{value || "vacío"}</code>
                </dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}
    </>
  );
}

const SIGN = { added: "+", removed: "−", same: " " } as const;
const SPOKEN = { added: "Añadido: ", removed: "Quitado: ", same: "" } as const;

function Lines({ lines }: { lines: DiffLine[] }) {
  return lines.map((line, index) =>
    line.kind === "skip" ? (
      <p className="diff-skip" key={index}>
        Hay texto sin cambios que no se muestra
      </p>
    ) : (
      <p className={`diff-line is-${line.kind}`} key={index}>
        <span className="diff-sign" aria-hidden="true">
          {SIGN[line.kind]}
        </span>
        <span>
          <span className="visually-hidden">{SPOKEN[line.kind]}</span>
          {line.text}
        </span>
      </p>
    ),
  );
}

function EditedDocument({ file }: { file: DiffFile }) {
  const rest = file.lines.slice(LINES_AT_FIRST);
  return (
    <div className="diff">
      <Lines lines={file.lines.slice(0, LINES_AT_FIRST)} />
      {rest.length ? (
        <details>
          <summary>Ver las {rest.length} líneas restantes</summary>
          <Lines lines={rest} />
        </details>
      ) : null}
    </div>
  );
}

function changeText(file: DiffFile): string {
  if (file.change === "NEW")
    return "Documento nuevo: se añade todo este texto.";
  if (file.change === "DELETED")
    return "Se elimina el documento: se quita todo este texto.";
  const { added, removed } = changeCounts(file);
  return `Documento modificado: ${quantity(added, "línea añadida", "líneas añadidas")} y ${quantity(removed, "línea quitada", "líneas quitadas")}.`;
}

/** The change itself, readable first and exact underneath. */
export function Proposal({ files, diff }: { files: DiffFile[]; diff: string }) {
  return (
    <>
      {files.map((file, index) => (
        <article className="proposal" key={`${file.path}-${index}`}>
          <p className="proposal-change">{changeText(file)}</p>
          {file.change === "NEW" ? (
            <NewDocument file={file} />
          ) : (
            <EditedDocument file={file} />
          )}
          <TechDetails
            summary="Ubicación del documento"
            items={[
              ["Ruta", file.path],
              ["Ruta anterior", file.previousPath],
            ]}
          />
        </article>
      ))}
      <details className="tech">
        <summary>Comparación exacta, línea por línea</summary>
        <pre>{diff}</pre>
      </details>
    </>
  );
}
