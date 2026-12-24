"use client";
import { t } from "../../lib/i18n";

import Link from "next/link";
import type { ReactNode } from "react";
import {
  byFile,
  countOf,
  databaseName,
  fileOfId,
  isDatabaseId,
  isSymbolId,
  lastPart,
  moduleTitle,
  moduleWord,
  neighboursOf,
  parentOf,
  shortenPath,
  symbolMark,
  symbolWord,
  technologiesOf,
  type FileUse,
  type NamingDocument,
  type Neighbour,
  type PlaceAnswer,
  type SymbolAnswer,
  type SymbolBrief,
} from "../../lib/code-map";
import { documentTypeLabel } from "../../lib/knowledge-words";
import { CopyValue } from "../components/copy-value";
import { Authority } from "../components/ui";
import { useAnswer } from "./use-answer";

export interface Around {
  project: string;
  modules: readonly string[];
  /** What the repository is called where it is kept. */
  name: string;
  /** The whole repository, always at hand. */
  root: PlaceAnswer | null;
  /** The level on screen. */
  level: PlaceAnswer | null;
  /** Opens the details of a part, going to where it is when it is not here. */
  reveal: (id: string) => void;
  enter: (id: string) => void;
  impact: (id: string) => void;
}

const SHOWN = 6;

/** Everything known about one part, or about the place itself. */
export function Details({ id, around }: { id: string; around: Around }) {
  if (isDatabaseId(id)) return <Database id={id} around={around} />;
  return isSymbolId(id) ? (
    <SymbolDetails key={id} id={id} around={around} />
  ) : (
    <PlaceDetails key={id} id={id} around={around} />
  );
}

function Head({
  kind,
  title,
  path,
  children,
}: {
  kind: string;
  title: string;
  path?: string;
  children?: ReactNode;
}) {
  return (
    <header>
      <p className="code-kind">{kind}</p>
      <h2>{title}</h2>
      {path ? <CopyValue value={path} label={t("la ruta")} /> : null}
      {children ? <div className="actions">{children}</div> : null}
    </header>
  );
}

function Part({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: ReactNode;
}) {
  return (
    <section>
      <h3>
        {title}
        {count === undefined ? null : <span>{count}</span>}
      </h3>
      {children}
    </section>
  );
}

/** What it does: agreed by the team, or in the words of whoever wrote it. */
function Purpose({
  agreed,
  written,
}: {
  agreed?: string | undefined;
  written?: string | undefined;
}) {
  if (agreed)
    return (
      <div className="code-purpose">
        <p>{agreed}</p>
        <Authority kind="approved" label={t("Explicación aprobada")} />
      </div>
    );
  if (written)
    return (
      <div className="code-purpose">
        <p>{written}</p>
        <small>{t("Lo dice su autor, en el código")}</small>
      </div>
    );
  return null;
}

/** The first ones in view, the rest behind their number. */
function Some<Item>({
  items,
  children,
}: {
  items: readonly Item[];
  children: (item: Item) => ReactNode;
}) {
  const rest = items.slice(SHOWN);
  return (
    <>
      <ul>{items.slice(0, SHOWN).map(children)}</ul>
      {rest.length ? (
        <details>
          <summary>{t`Ver ${rest.length} más`}</summary>
          <ul>{rest.map(children)}</ul>
        </details>
      ) : null}
    </>
  );
}

function Neighbours({
  title,
  items,
  around,
}: {
  title: string;
  items: readonly Neighbour[];
  around: Around;
}) {
  if (!items.length) return null;
  const name = (id: string) =>
    isDatabaseId(id)
      ? databaseName(id)
      : isSymbolId(id)
        ? id.split("#")[1]!
        : around.modules.includes(id)
          ? moduleTitle(id, around.modules)
          : shortenPath(id, 34);
  return (
    <Part title={title} count={items.length}>
      <Some items={items}>
        {({ id, uses }) => (
          <li key={id}>
            <button type="button" title={id} onClick={() => around.reveal(id)}>
              <span>{name(id)}</span>
              {uses && !isDatabaseId(id) ? (
                <small>{countOf(uses, t("uso"), t("usos"))}</small>
              ) : null}
            </button>
          </li>
        )}
      </Some>
    </Part>
  );
}

function Symbols({
  title,
  symbols,
  around,
  count = false,
}: {
  title: string;
  symbols: readonly SymbolBrief[];
  around: Around;
  count?: boolean;
}) {
  if (!symbols.length) return null;
  return (
    <Part title={title} {...(count ? { count: symbols.length } : {})}>
      <Some items={symbols}>
        {(symbol) => (
          <li key={symbol.id}>
            <button
              type="button"
              className="code-symbol"
              title={symbol.id}
              onClick={() => around.reveal(symbol.id)}
            >
              <span
                className={`code-mark is-${symbol.kind}`}
                aria-hidden="true"
              >
                {symbolMark(symbol.kind)}
              </span>
              <span>
                <strong>{symbol.name.split(".").at(-1)}</strong>
                {symbol.signature ? (
                  <code>{shapeOf(symbol)}</code>
                ) : (
                  <small>{symbolWord(symbol.kind)}</small>
                )}
                {symbol.doc ? <em>{symbol.doc}</em> : null}
              </span>
            </button>
          </li>
        )}
      </Some>
    </Part>
  );
}

/** A signature without the name, which is said just above. */
function shapeOf({ name, signature }: SymbolBrief): string {
  const own = name.split(".").at(-1)!.replaceAll("$", "\\$");
  const at = signature!.search(new RegExp(`(?<![\\w$])${own}(?![\\w$])`, "u"));
  const rest = at < 0 ? signature! : signature!.slice(at + own.length);
  return (
    rest
      .replace(/\s+/gu, " ")
      .replace(/([([]) /gu, "$1")
      .replace(/,? ([)\]])/gu, "$1")
      .trim() || signature!
  );
}

function Files({
  title,
  files,
  around,
}: {
  title: string;
  files: readonly FileUse[];
  around: Around;
}) {
  if (!files.length) return null;
  return (
    <Part title={title} count={files.length}>
      <Some items={files}>
        {({ file, lines, within }) => (
          <li key={file}>
            <button
              type="button"
              title={[file, ...within].join("\n")}
              onClick={() => around.reveal(file)}
            >
              <span>
                {lastPart(file)}
                <small>{shortenPath(parentOf(file) || "/", 36)}</small>
              </span>
              {lines.length ? (
                <small>
                  {lines.length === 1 ? t("línea") : t("líneas")}{" "}
                  {lines.slice(0, 3).join(", ")}
                  {lines.length > 3 ? "…" : ""}
                </small>
              ) : null}
            </button>
          </li>
        )}
      </Some>
    </Part>
  );
}

function Knowledge({ documents }: { documents: readonly NamingDocument[] }) {
  if (!documents.length) return null;
  return (
    <Part title={t("Decisiones y reglas")} count={documents.length}>
      <ul>
        {documents.map(({ id, title, type }) => (
          <li key={id}>
            <Link href={`/documents/${id}`}>
              <span>{title}</span>
              <small>{documentTypeLabel(type)}</small>
            </Link>
          </li>
        ))}
      </ul>
    </Part>
  );
}

const plain = (file: string): FileUse => ({ file, lines: [], within: [] });

function Unavailable({ problem }: { problem: string | null }) {
  return (
    <p className="muted" role="status">
      {problem === "PLACE_NOT_FOUND" || problem === "SYMBOL_NOT_FOUND"
        ? t("Ya no está en el mapa.")
        : problem
          ? t("No se pudo leer. Prueba otra vez.")
          : t("Cargando…")}
    </p>
  );
}

function PlaceDetails({ id, around }: { id: string; around: Around }) {
  const { root, level, modules } = around;
  // The root module and the whole repository are asked in the same way.
  const { data, problem } = useAnswer<PlaceAnswer>(around.project, "map", {
    at: id === "." ? "" : id,
  });
  if (!data || !root) return <Unavailable problem={problem} />;
  const { here } = data;
  const node = [...(level?.nodes ?? []), ...root.nodes].find(
    (one) => one.id === id,
  );
  const { file } = here;

  if (!id)
    return (
      <>
        <Head kind={t("Repositorio")} title={around.name} />
        <Purpose agreed={here.purpose} />
        <dl className="facts">
          <Fact name={t("Contiene")}>
            {[
              countOf(modules.length, t("módulo"), t("módulos")),
              countOf(here.files ?? 0, t("archivo"), t("archivos")),
              countOf(here.symbols ?? 0, t("símbolo"), t("símbolos")),
            ].join(", ")}
          </Fact>
        </dl>
        <Symbols
          title={t("Lo más usado")}
          symbols={here.main}
          around={around}
        />
        <Knowledge documents={here.knowledge} />
      </>
    );

  const module = id === "." ? undefined : here.module;
  const known = modules.includes(id);
  // Of a file its own level says what it uses; of the rest, the level around.
  const links = file
    ? data.links.map((link) => ({
        ...link,
        from: isSymbolId(link.from) ? id : link.from,
        to: isSymbolId(link.to) ? id : link.to,
      }))
    : known
      ? root.links
      : (level?.links ?? []);
  const joined = new Map<string, { from: string; to: string; uses: number }>();
  for (const link of links) {
    if (link.from === link.to) continue;
    const key = `${link.from}\0${link.to}`;
    const before = joined.get(key)?.uses ?? 0;
    joined.set(key, { ...link, uses: before + link.uses });
  }
  const near = neighboursOf(id, [...joined.values()]);
  const users = here.usedBy ?? [];
  const tests = here.tests ?? [];
  const technologies = (root.here.technologies ?? []).filter(
    (one) => one.modules.includes(id) && one.kind !== "language",
  );
  const languages = file
    ? [file.language]
    : (module?.languages ??
      technologiesOf(root.here.technologies ?? [], "language")
        .filter((one) => one.modules.includes(id))
        .map(({ name }) => name));
  const main = file
    ? [...here.main].sort(
        (left, right) =>
          Number(right.kind === "function" || right.kind === "class") -
          Number(left.kind === "function" || left.kind === "class"),
      )
    : here.main;
  const size = file?.lines ?? module?.lines ?? node?.size ?? 0;
  const kind = file
    ? file.test
      ? t("Archivo de pruebas")
      : t("Archivo")
    : module
      ? moduleWord(module.kind)
      : t("Carpeta");

  return (
    <>
      <Head
        kind={kind}
        title={known ? moduleTitle(id, modules) : lastPart(id)}
        {...(id === "." ? {} : { path: id })}
      >
        {id === "." || data.at === level?.at ? null : (
          <button
            type="button"
            className="button-primary"
            onClick={() => around.enter(id)}
          >
            {t("Entrar aquí")}
          </button>
        )}
        {file ? (
          <button type="button" onClick={() => around.impact(id)}>
            {t("Ver qué afecta")}
          </button>
        ) : null}
      </Head>
      <Purpose
        agreed={id === "." ? node?.purpose : (here.purpose ?? node?.purpose)}
        written={module?.description ?? file?.doc ?? node?.detail}
      />
      <dl className="facts">
        {size ? (
          <Fact name={t("Tamaño")}>
            {[
              ...(module
                ? [countOf(module.files, t("archivo"), t("archivos"))]
                : []),
              countOf(size, t("línea"), t("líneas")),
            ].join(", ")}
          </Fact>
        ) : null}
        {languages.length ? (
          <Fact name={t("Lenguaje")}>{languages.join(", ")}</Fact>
        ) : null}
        {(
          [
            ["framework", t("Marcos")],
            ["database", t("Bases de datos")],
            ["library", t("Librerías")],
            ["tool", t("Herramientas")],
          ] as const
        ).map(([of, name]) => {
          const held = technologiesOf(technologies, of);
          return held.length ? (
            <Fact key={of} name={name}>
              {held
                .map(({ name: one, version }) =>
                  version ? `${one} ${version}` : one,
                )
                .join(", ")}
            </Fact>
          ) : null;
        })}
        {file?.libraries.length ? (
          <Fact name={t("Librerías")}>{file.libraries.join(", ")}</Fact>
        ) : null}
      </dl>
      {id === "." ? null : (
        <Symbols
          title={t("Lo más importante")}
          symbols={main}
          around={around}
        />
      )}
      <Neighbours title={t("Usa")} items={near.uses} around={around} />
      {file ? (
        <Files
          title={t("Lo usan")}
          files={users.filter((path) => !tests.includes(path)).map(plain)}
          around={around}
        />
      ) : (
        <Neighbours title={t("Lo usan")} items={near.usedBy} around={around} />
      )}
      <Files title={t("Pruebas")} files={tests.map(plain)} around={around} />
      <Knowledge documents={here.knowledge} />
    </>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function SymbolDetails({ id, around }: { id: string; around: Around }) {
  const { data, problem } = useAnswer<SymbolAnswer>(around.project, "symbol", {
    ref: id,
  });
  if (!data?.symbol) return <Unavailable problem={problem} />;
  const { symbol, knowledge = [] } = data;
  const used = byFile(symbol.usedBy.filter(({ test }) => !test));
  const tests = byFile(symbol.usedBy.filter(({ test }) => test));
  const agreed = around.level?.nodes.find((one) => one.id === id)?.purpose;
  return (
    <>
      <Head
        kind={symbolWord(symbol.kind)}
        title={symbol.name}
        path={`${symbol.file}:${symbol.line}`}
      >
        {around.level?.at === symbol.file ? null : (
          <button
            type="button"
            className="button-primary"
            onClick={() => around.reveal(id)}
          >
            {t("Ver en su archivo")}
          </button>
        )}
        <button type="button" onClick={() => around.impact(id)}>
          {t("Ver qué afecta")}
        </button>
      </Head>
      <Purpose agreed={agreed} written={symbol.doc} />
      {symbol.signature ? (
        <pre className="code-signature" tabIndex={0}>
          {symbol.signature}
        </pre>
      ) : null}
      <Symbols
        title={t("Cumple el contrato")}
        symbols={symbol.fulfils}
        around={around}
      />
      <Symbols
        title={
          symbol.fulfils.length ? t("También lo cumplen") : t("Quién lo cumple")
        }
        symbols={symbol.fulfilledBy}
        around={around}
        count
      />
      <Symbols
        title={t("Miembros")}
        symbols={symbol.members}
        around={around}
        count
      />
      <Files title={t("Lo usan")} files={used} around={around} />
      <Symbols
        title={t("Usa")}
        symbols={symbol.uses.map((one) => one.symbol)}
        around={around}
        count
      />
      <Files title={t("Pruebas")} files={tests} around={around} />
      <Knowledge documents={knowledge} />
    </>
  );
}

function Database({ id, around }: { id: string; around: Around }) {
  const name = databaseName(id);
  const known = around.root?.here.technologies?.find(
    (one) => one.kind === "database" && one.name === name,
  );
  return (
    <>
      <Head kind={t("Base de datos")} title={name} />
      {known?.version ? (
        <dl className="facts">
          <Fact name={t("Versión")}>{known.version}</Fact>
        </dl>
      ) : null}
      <Neighbours
        title={t("Lo usan")}
        items={(known?.modules ?? []).map((module) => ({ id: module }))}
        around={around}
      />
    </>
  );
}

/** Where a part is drawn: a symbol in its file, a file in its folder. */
export function homeOf(id: string, modules: readonly string[]): string {
  if (isSymbolId(id)) return fileOfId(id);
  if (modules.includes(id) || isDatabaseId(id)) return "";
  return parentOf(id);
}
