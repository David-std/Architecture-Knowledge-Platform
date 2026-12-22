import {
  inlineParts,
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
    case "table":
      return <pre>{block.text}</pre>;
    case "quote":
      return (
        <blockquote>
          <Inline text={block.text} />
        </blockquote>
      );
    case "page":
      return <p className="document-page">Página {block.text} del original</p>;
    // A comment of the source: kept in the full text, not part of reading it.
    case "hidden":
      return null;
    default:
      return (
        <p>
          <Inline text={block.text} />
        </p>
      );
  }
}

/** The body of a document as text; its own title is the page's heading. */
export function DocumentText({
  document,
  title,
}: {
  document: ProposalDocument;
  title: string;
}) {
  const [first, ...rest] = document.blocks;
  const blocks =
    first?.kind === "heading" && first.text.trim() === title.trim()
      ? rest
      : document.blocks;
  return (
    <div className="document">
      {blocks.map((block, index) => (
        <Block key={index} block={block} />
      ))}
    </div>
  );
}
