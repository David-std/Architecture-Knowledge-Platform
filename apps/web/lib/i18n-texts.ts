import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

/**
 * The texts of the console, read from its own source: what goes through
 * `t()`, and Spanish that was left outside it. Used by the tests only.
 */
const LEFT_OUT =
  /[áéíóúñ¿¡«»]|(?:^|[\s(])(?:de|del|la|el|que|los|las|una|un|sin|con|por|para|solo|se|su|al|ya|lo)(?=\s|$)/iu;
/** Text that is not shown by the console: drawings, and Markdown it writes. */
const NOT_SHOWN =
  /(\.test|i18n[^/]*|document-template|proposal-text|proposal-excerpt)\.tsx?$/u;

function sources(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/u.test(entry.name) ? [full] : [];
  });
}

const isT = (node: ts.Node) => ts.isIdentifier(node) && node.text === "t";

export function consoleTexts(root: string): {
  keys: Map<string, string>;
  untranslated: string[];
} {
  const keys = new Map<string, string>();
  const untranslated: string[] = [];
  for (const file of ["app", "lib"].flatMap((name) =>
    sources(path.join(root, name)),
  )) {
    const name = path.relative(root, file).replaceAll("\\", "/");
    if (NOT_SHOWN.test(name)) continue;
    const source = ts.createSourceFile(
      file,
      fs.readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && isT(node.expression)) {
        const [text] = node.arguments;
        if (text && ts.isStringLiteralLike(text)) {
          keys.set(text.text.trim(), name);
          return;
        }
      }
      if (ts.isTaggedTemplateExpression(node) && isT(node.tag)) {
        const { template } = node;
        if (ts.isTemplateExpression(template)) {
          keys.set(
            template.templateSpans
              .reduce(
                (all, span, index) => `${all}{${index}}${span.literal.text}`,
                template.head.text,
              )
              .trim(),
            name,
          );
          template.templateSpans.forEach((span) => visit(span.expression));
        }
        return;
      }
      if (
        (ts.isStringLiteralLike(node) ||
          ts.isJsxText(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddleOrTemplateTail(node)) &&
        LEFT_OUT.test(node.text)
      )
        untranslated.push(`${name}: ${node.text.trim()}`);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { keys, untranslated };
}
