import { existsSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import {
  firstSentence,
  type EdgeKind,
  type Extraction,
  type LanguageExtractor,
  type MapEdge,
  type MapSymbol,
  type SymbolKind,
} from "./model.js";

type Draft = Omit<MapSymbol, "rank" | "hash">;

const returnsFunction = (type: ts.TypeNode): boolean =>
  ts.isFunctionTypeNode(type) ||
  ts.isIndexedAccessTypeNode(type) ||
  (ts.isParenthesizedTypeNode(type) && returnsFunction(type.type));

const isFunctionValue = (node: ts.Expression | undefined): boolean =>
  !!node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));

const isTopLevelVariable = (node: ts.VariableDeclaration): boolean =>
  ts.isVariableStatement(node.parent.parent) &&
  ts.isSourceFile(node.parent.parent.parent);

function kindOf(node: ts.Node): SymbolKind | null {
  if (ts.isFunctionDeclaration(node)) return "function";
  if (ts.isClassDeclaration(node)) return "class";
  if (ts.isInterfaceDeclaration(node)) return "interface";
  if (ts.isTypeAliasDeclaration(node)) return "type";
  if (ts.isEnumDeclaration(node)) return "enum";
  if (
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessor(node) ||
    ts.isSetAccessor(node)
  )
    return "method";
  if (
    ts.isMethodSignature(node) ||
    (ts.isPropertySignature(node) && node.type && returnsFunction(node.type))
  )
    return "contract";
  if (ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node))
    return isFunctionValue(node.initializer) ? "method" : null;
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name))
    return isFunctionValue(node.initializer)
      ? "function"
      : isTopLevelVariable(node)
        ? "const"
        : null;
  return null;
}

function nameOf(node: ts.Node): string | null {
  if (ts.isConstructorDeclaration(node)) return "constructor";
  const { name } = node as ts.NamedDeclaration;
  return name &&
    (ts.isIdentifier(name) ||
      ts.isStringLiteral(name) ||
      ts.isPrivateIdentifier(name))
    ? name.text
    : null;
}

/** The declaration without its body, on one line. */
function signatureOf(node: ts.Node, source: ts.SourceFile): string | undefined {
  const body =
    (node as ts.FunctionLikeDeclaration).body ??
    (ts.isVariableDeclaration(node) &&
    node.initializer &&
    isFunctionValue(node.initializer)
      ? (node.initializer as ts.ArrowFunction).body
      : undefined);
  const callable =
    body !== undefined ||
    ts.isMethodSignature(node) ||
    ts.isPropertySignature(node);
  if (!callable && !ts.isTypeAliasDeclaration(node)) return undefined;
  const text = source.text
    .slice(node.getStart(source), body ? body.getStart(source) : node.end)
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu, "")
    .replace(/\s+/gu, " ")
    .replace(/\s*=>\s*$|\s*=\s*$/u, "")
    .replace(/^export (?:default )?/u, "")
    .trim();
  return text.length > 240 ? `${text.slice(0, 239)}…` : text;
}

function documentationOf(
  node: ts.Node,
  source: ts.SourceFile,
): string | undefined {
  const owner = ts.isVariableDeclaration(node) ? node.parent.parent : node;
  const ranges = ts.getLeadingCommentRanges(source.text, owner.getFullStart());
  const last = ranges?.at(-1);
  return last && source.text.slice(last.pos, last.pos + 3) === "/**"
    ? firstSentence(source.text.slice(last.pos, last.end))
    : undefined;
}

/** Workspace packages point at their sources, not at what was built. */
function workspacePaths(
  root: string,
  manifests: ReadonlyMap<string, string>,
): ts.MapLike<string[]> {
  const paths: ts.MapLike<string[]> = {};
  for (const [file, text] of manifests) {
    if (!file.endsWith("package.json") || file === "package.json") continue;
    let name: unknown;
    try {
      name = (JSON.parse(text) as { name?: unknown }).name;
    } catch {
      continue;
    }
    const folder = path.posix.join(root, path.posix.dirname(file));
    const entry = ["src/index.ts", "src/index.tsx", "index.ts", "src/main.ts"]
      .map((candidate) => `${folder}/${candidate}`)
      .find(existsSync);
    if (typeof name !== "string" || !entry) continue;
    paths[name] = [entry];
    paths[`${name}/*`] = [`${folder}/src/*`, `${folder}/*`];
  }
  return paths;
}

/** Aliases such as "@/": from the tsconfig of the folder, or one above it. */
function configuredPaths(
  root: string,
  files: readonly string[],
): ts.MapLike<string[]> {
  const found: ts.MapLike<string[]> = {};
  const folders = new Set(
    files.map((file) => file.split("/").slice(0, 2).join("/")),
  );
  for (const folder of ["", ...folders]) {
    const config = path.posix.join(root, folder, "tsconfig.json");
    if (!existsSync(config)) continue;
    const { config: json } = ts.readConfigFile(config, (name) =>
      ts.sys.readFile(name),
    ) as { config?: { compilerOptions?: ts.CompilerOptions } };
    const base = path.posix.join(
      path.posix.dirname(config),
      json?.compilerOptions?.baseUrl ?? ".",
    );
    for (const [alias, targets] of Object.entries(
      json?.compilerOptions?.paths ?? {},
    ))
      if (Array.isArray(targets))
        (found[alias] ??= []).push(
          ...targets.map((target) => path.posix.join(base, target)),
        );
  }
  return found;
}

/**
 * TypeScript and JavaScript through the compiler's own type checker: a use is
 * tied to the declaration it really resolves to, never to one of the same
 * name, and a call through an interface to whoever fulfils it.
 */
export function typescriptExtractor(
  options: {
    /** Folder of lib.*.d.ts when the compiler is packed into one file. */
    libraryFolder?: string;
  } = {},
): LanguageExtractor {
  return {
    language: "TypeScript",
    reading: "types",
    languageOf: (file) =>
      /\.[cm]?jsx?$/u.test(file) ? "JavaScript" : "TypeScript",
    extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
    async extract({ root, files, manifests }): Promise<Extraction> {
      const base = path.resolve(root).replaceAll("\\", "/");
      const absolute = (file: string) => `${base}/${file}`;
      const texts = new Map(
        files.map(({ path: file, text }) => [absolute(file), text]),
      );
      const compilerOptions: ts.CompilerOptions = {
        target: ts.ScriptTarget.ES2023,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        jsx: ts.JsxEmit.Preserve,
        allowJs: true,
        noEmit: true,
        skipLibCheck: true,
        strict: true,
        types: [],
        lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
        paths: {
          ...configuredPaths(
            base,
            files.map(({ path: file }) => file),
          ),
          ...workspacePaths(base, manifests),
        },
      };
      const host = ts.createCompilerHost(compilerOptions);
      if (options.libraryFolder) {
        const folder = options.libraryFolder;
        host.getDefaultLibLocation = () => folder;
        host.getDefaultLibFileName = (given) =>
          `${folder}/${ts.getDefaultLibFileName(given)}`;
      }
      const readFile = host.readFile.bind(host);
      host.readFile = (file) => texts.get(file) ?? readFile(file);
      const program = ts.createProgram(
        [...texts.keys()],
        compilerOptions,
        host,
      );
      const checker = program.getTypeChecker();

      const symbols = new Map<string, Draft>();
      const declared = new Map<ts.Node, string>();
      const edges = new Map<string, MapEdge>();
      const libraries = new Map<string, string[]>();
      const docs = new Map<string, string>();
      const gaps: string[] = [];
      const mine = new Set([...texts.keys()].map((file) => file.toLowerCase()));
      const relative = (file: string) => file.slice(base.length + 1);

      const sources: Array<[string, ts.SourceFile]> = [];
      for (const { path: file } of files) {
        const source = program.getSourceFile(absolute(file));
        if (source) sources.push([file, source]);
        else gaps.push(`${file}: not read`);
      }

      for (const [file, source] of sources) {
        const opening = ts
          .getLeadingCommentRanges(source.text, 0)
          ?.find(
            ({ pos }) =>
              !/^\/\*?\s*(?:eslint|@ts-)/u.test(
                source.text.slice(pos, pos + 14),
              ),
          );
        const first = source.statements[0];
        // A comment that belongs to the first declaration is not of the file.
        if (
          opening &&
          (!first ||
            ts.isImportDeclaration(first) ||
            /\n\s*\n/u.test(source.text.slice(opening.end, first.getStart())))
        ) {
          const said = firstSentence(
            source.text.slice(opening.pos, opening.end),
          );
          if (said) docs.set(file, said);
        }
        const visit = (node: ts.Node, owner: string | null): void => {
          let inside = owner;
          const kind = kindOf(node);
          const name = kind && nameOf(node);
          if (kind && name) {
            const line =
              source.getLineAndCharacterOfPosition(node.getStart(source)).line +
              1;
            const parent = owner ? symbols.get(owner) : undefined;
            const member =
              parent && ["class", "interface", "type"].includes(parent.kind)
                ? parent
                : undefined;
            const full = member ? `${member.name}.${name}` : name;
            let id = `${file}#${full}`;
            const same = symbols.get(id);
            const top =
              ts.isSourceFile(node.parent) ||
              (ts.isVariableDeclaration(node) && isTopLevelVariable(node));
            // A type and a value of one name are one thing to whoever uses it,
            // and so are the signatures of an overloaded method.
            if (same && same.line !== line && !top && !member) id += `@${line}`;
            if (!symbols.has(id)) {
              const signature = signatureOf(node, source);
              const doc = documentationOf(node, source);
              symbols.set(id, {
                id,
                file,
                name: full,
                kind,
                line,
                end: source.getLineAndCharacterOfPosition(node.end).line + 1,
                exported:
                  (ts.getCombinedModifierFlags(node as ts.Declaration) &
                    ts.ModifierFlags.Export) !==
                  0,
                ...(signature ? { signature } : {}),
                ...(doc ? { doc } : {}),
                ...(member ? { owner: member.id } : {}),
              });
            } else if (same && same.line !== line) {
              (same.also ??= []).push(line);
              if (same.kind === kind && kind !== "const")
                same.end =
                  source.getLineAndCharacterOfPosition(node.end).line + 1;
            }
            declared.set(node, id);
            inside = id;
          }
          ts.forEachChild(node, (child) => visit(child, inside));
        };
        visit(source, null);
      }

      const add = (from: string, to: string, kind: EdgeKind, line: number) => {
        const key = `${from}\0${to}\0${kind}`;
        const known = edges.get(key);
        if (!known) edges.set(key, { from, to, kind, lines: [line] });
        else if (known.lines.at(-1) !== line) known.lines.push(line);
      };
      const aliased = (symbol: ts.Symbol | undefined) => {
        if (!symbol || !(symbol.flags & ts.SymbolFlags.Alias)) return symbol;
        try {
          return checker.getAliasedSymbol(symbol);
        } catch {
          return undefined;
        }
      };
      const idOf = (symbol: ts.Symbol | undefined): string | null => {
        for (const declaration of symbol?.declarations ?? []) {
          const id = declared.get(declaration);
          if (id) return id;
        }
        return null;
      };
      const resolve = (node: ts.Identifier | ts.PrivateIdentifier) =>
        idOf(aliased(checker.getSymbolAtLocation(node))) ??
        (ts.isShorthandPropertyAssignment(node.parent)
          ? idOf(
              aliased(checker.getShorthandAssignmentValueSymbol(node.parent)),
            )
          : null);
      const fulfils = (member: ts.Node, type: ts.Type, name: string) => {
        const from = declared.get(member);
        if (!from) return;
        for (const part of type.isUnion() ? type.types : [type]) {
          const to = idOf(part.getProperty(name));
          if (to && to !== from)
            add(from, to, "implements", symbols.get(from)!.line);
        }
      };

      // What is handed over where a contract is expected fulfils it, whether
      // or not its class says so: the language goes by shape.
      const matched = new Set<string>();
      const handedOver = (node: ts.Expression) => {
        // What is expected is dear to work out, so it is asked only for what
        // may be a class of ours: a name, a new object or what a call gives.
        if (
          !ts.isIdentifier(node) &&
          !ts.isNewExpression(node) &&
          !ts.isPropertyAccessExpression(node) &&
          !ts.isCallExpression(node)
        )
          return;
        const given = checker.getTypeAtLocation(node);
        const ours = (given.isUnion() ? given.types : [given]).flatMap(
          (type) => {
            const id = idOf(type.symbol);
            const kind = id && symbols.get(id)?.kind;
            return kind === "class" || kind === "interface"
              ? [{ type, own: id! }]
              : [];
          },
        );
        if (!ours.length) return;
        const wanted = checker.getContextualType(node);
        if (!wanted) return;
        for (const asked of wanted.isUnion() ? wanted.types : [wanted]) {
          const contract = idOf(asked.symbol);
          if (!contract) continue;
          for (const { type, own } of ours) {
            if (own === contract || matched.has(`${own}\0${contract}`))
              continue;
            matched.add(`${own}\0${contract}`);
            if (!checker.isTypeAssignableTo(type, asked)) continue;
            for (const member of asked.getProperties()) {
              const to = idOf(member);
              const from = idOf(type.getProperty(member.name));
              if (from && to && from !== to)
                add(from, to, "implements", symbols.get(from)!.line);
            }
          }
        }
      };

      for (const [file, source] of sources) {
        const lineOf = (node: ts.Node) =>
          source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        const outside = new Set<string>();
        const visit = (node: ts.Node, owner: string | null): void => {
          const inside = declared.get(node) ?? owner;
          const specifier =
            (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
            node.moduleSpecifier
              ? node.moduleSpecifier
              : ts.isCallExpression(node) &&
                  node.expression.kind === ts.SyntaxKind.ImportKeyword
                ? node.arguments[0]
                : undefined;
          if (specifier && ts.isStringLiteral(specifier)) {
            const target = checker
              .getSymbolAtLocation(specifier)
              ?.declarations?.find(ts.isSourceFile);
            if (target && mine.has(target.fileName.toLowerCase()))
              add(file, relative(target.fileName), "imports", lineOf(node));
            else if (!/^[./]/u.test(specifier.text))
              outside.add(
                specifier.text.startsWith("node:")
                  ? "node"
                  : specifier.text
                      .split("/")
                      .slice(0, specifier.text.startsWith("@") ? 2 : 1)
                      .join("/"),
              );
          }
          if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
            const { parent } = node;
            const declares =
              (parent as ts.NamedDeclaration).name === node &&
              declared.has(parent);
            if (
              !declares &&
              !ts.isImportSpecifier(parent) &&
              !ts.isImportClause(parent) &&
              !ts.isExportSpecifier(parent)
            ) {
              const to = resolve(node);
              if (to && to !== inside) {
                const called =
                  ((ts.isCallExpression(parent) ||
                    ts.isNewExpression(parent)) &&
                    parent.expression === node) ||
                  (ts.isPropertyAccessExpression(parent) &&
                    parent.name === node &&
                    ts.isCallExpression(parent.parent) &&
                    parent.parent.expression === parent);
                const heritage =
                  ts.isExpressionWithTypeArguments(parent) &&
                  ts.isHeritageClause(parent.parent)
                    ? parent.parent.token
                    : null;
                add(
                  inside ?? file,
                  to,
                  heritage === ts.SyntaxKind.ImplementsKeyword
                    ? "implements"
                    : heritage
                      ? "extends"
                      : called
                        ? "calls"
                        : "uses",
                  lineOf(node),
                );
              }
            }
          }
          if (ts.isCallExpression(node) || ts.isNewExpression(node))
            node.arguments?.forEach(handedOver);
          else if (
            (ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node)) &&
            node.initializer
          )
            handedOver(node.initializer);
          else if (ts.isReturnStatement(node) && node.expression)
            handedOver(node.expression);
          if (ts.isClassLike(node))
            for (const clause of node.heritageClauses ?? [])
              for (const base of clause.types) {
                const type = checker.getTypeAtLocation(base);
                for (const member of node.members)
                  if (member.name && declared.has(member))
                    fulfils(member, type, member.name.getText(source));
              }
          if (ts.isObjectLiteralExpression(node) && node.properties.length) {
            const type = checker.getContextualType(node);
            if (type)
              for (const property of node.properties) {
                if (!property.name) continue;
                const named = property.name.getText(source);
                if (declared.has(property)) fulfils(property, type, named);
                else
                  // Its value comes from elsewhere, but it still fills the
                  // member that the type asks for.
                  for (const part of type.isUnion() ? type.types : [type]) {
                    const to = idOf(part.getProperty(named));
                    if (to && to !== inside)
                      add(inside ?? file, to, "uses", lineOf(property));
                  }
              }
          }
          ts.forEachChild(node, (child) => visit(child, inside));
        };
        visit(source, null);
        if (outside.size) libraries.set(file, [...outside].sort());
      }
      return {
        symbols: [...symbols.values()],
        edges: [...edges.values()],
        libraries,
        docs,
        gaps,
      };
    },
  };
}
