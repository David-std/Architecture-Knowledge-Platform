import { localized, t } from "../../../lib/i18n";
import { fieldLabel } from "../../../lib/facts";
import { PipeTable } from "../../components/passage";
import { TechDetails } from "../../components/ui";
import { RawData } from "../../components/raw-data";
import { Fragment, type ReactNode } from "react";
import {
  changeCounts,
  extractPages,
  generatedClosing,
  generatedProvenance,
  provenanceFacts,
  joinBrokenLines,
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
      return (
        <p className="proposal-page">
          {t("Página ")}
          {block.text}
        </p>
      );
    case "hidden":
      return (
        <p className="proposal-hidden">
          <strong>{t("Comentario que no se verá al publicar:")}</strong>{" "}
          {block.text}
        </p>
      );
    case "quote":
      return (
        <blockquote>
          <Inline text={block.text} />
        </blockquote>
      );
    case "code":
      return <pre>{block.text}</pre>;
    case "table":
      return <PipeTable text={block.text} />;
    case "paragraph":
      return (
        <p>
          <Inline text={joinBrokenLines(block.text)} />
        </p>
      );
  }
}

function Blocks({ blocks }: { blocks: TextBlock[] }) {
  return blocks.map((block, index) => <Block key={index} block={block} />);
}

const PAGES_AT_FIRST = 6;

/** What was read from the original, set apart from what AKP wrote. */
function Extract({ blocks }: { blocks: TextBlock[] }) {
  const pages = extractPages(blocks).map(({ page, blocks: inside }, index) => (
    <section
      className="extract-page"
      key={index}
      aria-label={
        page ? t`Página ${page} del original` : t("Texto del original")
      }
    >
      {page ? (
        <p>
          {t("Página ")}
          {page}
        </p>
      ) : null}
      <div>
        {inside.length ? (
          <Blocks blocks={inside} />
        ) : (
          <p className="muted">{t("No se leyó texto en esta página.")}</p>
        )}
      </div>
    </section>
  ));
  return (
    <div className="extract">
      <h4>{t("Texto leído del original")}</h4>
      {pages.slice(0, PAGES_AT_FIRST)}
      {pages.length > PAGES_AT_FIRST ? (
        <details>
          <summary>
            {t("Ver las ")}
            {pages.length - PAGES_AT_FIRST}
            {t(" páginas restantes")}
          </summary>
          {pages.slice(PAGES_AT_FIRST)}
        </details>
      ) : null}
    </div>
  );
}

function NewDocument({ blocks }: { blocks: TextBlock[] }) {
  const system = generatedProvenance(blocks);
  const before = system ? blocks.slice(0, system.from) : [];
  const closing = generatedClosing(blocks);
  const text = blocks.slice(
    system ? system.to : 0,
    closing < 0 ? undefined : closing,
  );
  // After the provenance, ingestion opens the text it read with a heading.
  const first = text[0];
  const extracted =
    system && first?.kind === "heading" && first.text === "Machine extract";
  const rest = text.slice(BLOCKS_AT_FIRST);
  return (
    <div className="proposal-text">
      <Blocks blocks={before} />
      {system ? (
        <TechDetails
          summary={t("Procedencia que añade AKP")}
          items={provenanceFacts(blocks[system.from + 1])}
        />
      ) : null}
      {extracted ? (
        <Extract blocks={text.slice(1)} />
      ) : (
        <Blocks blocks={text.slice(0, BLOCKS_AT_FIRST)} />
      )}
      {!extracted && rest.length ? (
        <details>
          <summary>{t("Ver el resto del documento")}</summary>
          <Blocks blocks={rest} />
        </details>
      ) : null}
      {closing < 0 ? null : (
        <p className="muted">
          {t(
            "AKP cierra el documento con una nota fija, en inglés: conserva el texto leído y su origen, y no lo da por comprobado.",
          )}
        </p>
      )}
      {blocks.length ? null : <p>{t("El documento no tiene texto.")}</p>}
    </div>
  );
}

const SIGN = { added: "+", removed: "−", same: " " } as const;
const SPOKEN = localized(
  () => ({ added: t("Añadido: "), removed: t("Quitado: "), same: "" }) as const,
);

function Lines({ lines }: { lines: DiffLine[] }) {
  return lines.map((line, index) =>
    line.kind === "skip" ? (
      <p className="diff-skip" key={index}>
        {t("Hay texto sin cambios que no se muestra")}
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
          <summary>
            {t("Ver las ")}
            {rest.length}
            {t(" líneas restantes")}
          </summary>
          <Lines lines={rest} />
        </details>
      ) : null}
    </div>
  );
}

function changeText(file: DiffFile): string {
  if (file.change === "NEW")
    return t("Documento nuevo: se añade todo este texto.");
  if (file.change === "DELETED")
    return t("Se elimina el documento: se quita todo este texto.");
  const { added, removed } = changeCounts(file);
  return t`Documento modificado: ${quantity(added, t("línea añadida"), t("líneas añadidas"))} y ${quantity(removed, t("línea quitada"), t("líneas quitadas"))}.`;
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
        <Records summary={t("Ficha del documento y texto exacto")}>
          <Record
            title={t("Ubicación")}
            items={[
              [t("Ruta"), file.path],
              [t("Ruta anterior"), file.previousPath],
            ]}
          />
          <Record
            title={t("Ficha que se guarda")}
            items={(document?.fields ?? []).map(([name, value]) => [
              name ? fieldLabel(name) : t("Sin nombre"),
              value || t("Vacío"),
            ])}
          />
          {index === 0 ? (
            <RawData
              name={t("Comparación exacta, línea por línea")}
              file="cambio.diff"
              value={diff}
            />
          ) : null}
        </Records>
      </section>
    );
  });
}
