import { Fragment, type ReactNode } from "react";
import {
  changeCounts,
  generatedClosing,
  generatedProvenance,
  inlineParts,
  newDocumentText,
  readDocument,
  type DiffFile,
  type DiffLine,
  type TextBlock,
} from "../../../lib/proposal-text";
import { quantity } from "../../../lib/work-labels";
import { Record, Records } from "../../work/records";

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

function Blocks({ blocks }: { blocks: TextBlock[] }) {
  return blocks.map((block, index) => <Block key={index} block={block} />);
}

function NewDocument({ blocks }: { blocks: TextBlock[] }) {
  const system = generatedProvenance(blocks);
  const before = system ? blocks.slice(0, system.from) : [];
  const closing = generatedClosing(blocks);
  const text = blocks.slice(
    system ? system.to : 0,
    closing < 0 ? undefined : closing,
  );
  const rest = text.slice(BLOCKS_AT_FIRST);
  return (
    <div className="proposal-text">
      <Blocks blocks={before} />
      {system ? (
        <details className="proposal-system">
          <summary>Procedencia que añadió AKP al incorporarlo</summary>
          <Blocks blocks={blocks.slice(system.from + 1, system.to)} />
        </details>
      ) : null}
      <Blocks blocks={text.slice(0, BLOCKS_AT_FIRST)} />
      {rest.length ? (
        <details>
          <summary>Ver el resto del documento</summary>
          <Blocks blocks={rest} />
        </details>
      ) : null}
      {closing < 0 ? null : (
        <p className="muted">
          AKP cierra el documento con una nota fija, en inglés: conserva el
          texto leído y su origen, y no lo da por comprobado.
        </p>
      )}
      {blocks.length ? null : <p>El documento no tiene texto.</p>}
    </div>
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
export function Proposal({
  files,
  diff,
  note,
}: {
  files: DiffFile[];
  diff: string;
  note?: string | null;
}) {
  return files.map((file, index) => {
    const document =
      file.change === "NEW" ? readDocument(newDocumentText(file)) : null;
    const id = `review-change-${index}`;
    return (
      <section
        className="sheet"
        key={`${file.path}-${index}`}
        aria-labelledby={id}
      >
        <h2 className="sheet-kind" id={id}>
          {changeText(file)}
        </h2>
        {note ? <p className="sheet-note">{note}</p> : null}
        {document ? (
          <NewDocument blocks={document.blocks} />
        ) : (
          <EditedDocument file={file} />
        )}
        <Records summary="Cabecera, ubicación y comparación exacta">
          <Record
            title="Ubicación"
            items={[
              ["Ruta", file.path],
              ["Ruta anterior", file.previousPath],
            ]}
          />
          <Record
            title="Datos de la cabecera"
            items={(document?.fields ?? []).map(([name, value]) => [
              name || "sin nombre",
              value || "vacío",
            ])}
          />
          {index === 0 ? (
            <Record title="Comparación exacta, línea por línea" wide>
              <pre>{diff}</pre>
            </Record>
          ) : null}
        </Records>
      </section>
    );
  });
}
