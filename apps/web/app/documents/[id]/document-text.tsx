import { t } from "../../../lib/i18n";
import { PipeTable } from "../../components/passage";
import { TechDetails } from "../../components/ui";
import {
  extractPages,
  generatedClosing,
  generatedProvenance,
  provenanceFacts,
  inlineParts,
  joinBrokenLines,
  type ProposalDocument,
  type TextBlock,
} from "../../../lib/proposal-text";

function Inline({ text }: { text: string }) {
  return inlineParts(text).map((part, index) =>
    part.kind === "code" ? (
      <code key={index}>{part.text}</code>
    ) : part.kind === "strong" ? (
      <strong key={index}>{part.text}</strong>
    ) : (
      part.text
    ),
  );
}

function Block({ block }: { block: TextBlock }) {
  switch (block.kind) {
    case "heading":
      return block.level <= 2 ? (
        <h2>
          <Inline text={block.text} />
        </h2>
      ) : (
        <h3>
          <Inline text={block.text} />
        </h3>
      );
    case "list": {
      const items = block.items.map((item, index) => (
        <li key={index} style={{ marginLeft: `${item.depth * 1.25}rem` }}>
          <Inline text={item.text} />
        </li>
      ));
      return block.ordered ? <ol>{items}</ol> : <ul>{items}</ul>;
    }
    case "code":
      return <pre>{block.text}</pre>;
    case "table":
      return <PipeTable text={block.text} />;
    case "quote":
      return (
        <blockquote>
          <Inline text={block.text} />
        </blockquote>
      );
    case "page":
      return (
        <p className="document-page">
          {t("Página ")}
          {block.text}
          {t(" del original")}
        </p>
      );
    // A comment of the source: kept in the full text, not part of reading it.
    case "hidden":
      return null;
    default:
      return (
        <p>
          <Inline text={joinBrokenLines(block.text)} />
        </p>
      );
  }
}

function Blocks({ blocks }: { blocks: readonly TextBlock[] }) {
  return blocks.map((block, index) => <Block key={index} block={block} />);
}

/** What was read from an original, page by page, apart from what AKP wrote. */
function Extract({ blocks }: { blocks: readonly TextBlock[] }) {
  return (
    <div className="extract">
      <h2>{t("Texto leído del original")}</h2>
      {extractPages(blocks).map(({ page, blocks: inside }, index) => (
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
      ))}
    </div>
  );
}

/**
 * The body of a document as text; its own title is the page's heading. In a
 * document made from a source, the provenance and the closing note that
 * ingestion writes are folded, and the text it read is set apart.
 */
export function DocumentText({
  document,
  title,
}: {
  document: ProposalDocument;
  title: string;
}) {
  const [head] = document.blocks;
  const blocks =
    head?.kind === "heading" && head.text.trim() === title.trim()
      ? document.blocks.slice(1)
      : document.blocks;
  const system = generatedProvenance(blocks);
  const closing = generatedClosing(blocks);
  const text = blocks.slice(
    system ? system.to : 0,
    closing < 0 ? undefined : closing,
  );
  const first = text[0];
  // After the provenance, ingestion opens the text it read with a heading.
  const extracted =
    system && first?.kind === "heading" && first.text === "Machine extract";
  return (
    <div className="document">
      {system ? <Blocks blocks={blocks.slice(0, system.from)} /> : null}
      {extracted ? (
        <Extract blocks={text.slice(1)} />
      ) : (
        <Blocks blocks={text} />
      )}
      {system ? (
        <TechDetails
          summary={t("Procedencia que añade AKP")}
          items={provenanceFacts(blocks[system.from + 1])}
        />
      ) : null}
      {closing < 0 ? null : (
        <p className="muted">
          {t(
            "AKP cierra el documento con una nota fija, en inglés: conserva el texto leído y su origen, y no lo da por comprobado.",
          )}
        </p>
      )}
    </div>
  );
}
