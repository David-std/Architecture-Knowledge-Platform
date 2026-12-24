import { t } from "../../lib/i18n";
import {
  countOf,
  databaseName,
  groupDigits,
  isDatabaseId,
  fileMark,
  lastPart,
  moduleTitle,
  moduleWord,
  parentOf,
  shorten,
  shortenPath,
  symbolMark,
  symbolWord,
  technologiesOf,
  type ClassBox,
  type MapNode,
  type Technology,
} from "../../lib/code-map";
import { Icon } from "../components/icons";
import type { CanvasItem } from "./canvas";

export interface Said {
  title: string;
  about: string;
  /** Said to a screen reader and on hover, in full. */
  label: string;
}

/** The words of a part: its name, and the one thing that places it. */
export function wordsOf(
  node: MapNode,
  modules: readonly string[],
  technologies: readonly Technology[],
): Said {
  const lines = node.size
    ? countOf(node.size, t("línea"), t("líneas"))
    : t("Fuera de aquí");
  if (isDatabaseId(node.id)) {
    const title = databaseName(node.id);
    return { title, about: t("Base de datos"), label: title };
  }
  let title = lastPart(node.name);
  let about = lines;
  if (node.kind === "module") {
    title = moduleTitle(node.id, modules);
    const frameworks = technologiesOf(technologies, "framework")
      .filter((one) => one.modules.includes(node.id))
      .map(({ name }) => name);
    const kind = node.module ? moduleWord(node.module.kind) : null;
    about =
      [kind, frameworks.slice(0, 2).join(", ")].filter(Boolean).join(", ") ||
      (node.outside ? t("Módulo") : lines);
  } else if (node.kind === "symbol") {
    title = node.name;
    about = symbolWord(node.symbolKind ?? "function");
  } else if (node.outside) {
    about = shortenPath(parentOf(node.id) || "/", 28);
  }
  const why = node.purpose ?? node.detail;
  return { title, about, label: `${node.id}${why ? `\n${why}` : ""}` };
}

export function Mark({ node }: { node: MapNode }) {
  if (node.kind === "module" || node.kind === "folder")
    return (
      <span className="code-mark" aria-hidden="true">
        <Icon
          name={
            isDatabaseId(node.id)
              ? "record"
              : node.kind === "folder"
                ? "folder"
                : "base"
          }
          size={14}
        />
      </span>
    );
  return (
    <span
      className={`code-mark is-${node.symbolKind ?? "file"}`}
      aria-hidden="true"
    >
      {node.kind === "symbol"
        ? symbolMark(node.symbolKind ?? "function")
        : fileMark(node.name)}
    </span>
  );
}

/** Letters it takes the room of: capitals and underscores are wider. */
const roomFor = (text: string): number =>
  text.length + (text.match(/[A-Z_]/gu)?.length ?? 0) * 0.25;

const TITLE = 28;
const MOST_KEY = 5;

/** The parts of a level as boxes: size by lines, weight by how much it is used. */
export function mapCards(
  nodes: readonly MapNode[],
  modules: readonly string[],
  technologies: readonly Technology[],
): CanvasItem[] {
  const inside = nodes.filter(({ outside }) => !outside);
  const biggest = Math.max(1, ...inside.map(({ size }) => size));
  const key = new Set(
    [...inside]
      .sort((left, right) => right.rank - left.rank)
      .slice(0, Math.min(MOST_KEY, Math.floor(inside.length / 6)))
      .map(({ id }) => id),
  );
  return nodes.map((node) => {
    const { title, about, label } = wordsOf(node, modules, technologies);
    const shown = shorten(title, TITLE);
    const important = key.has(node.id);
    const database = isDatabaseId(node.id);
    const text = Math.max(
      roomFor(shown) * (important ? 10 : 8.7),
      about.length * 7.1,
    );
    return {
      id: node.id,
      label,
      ...(node.outside ? { outside: true } : {}),
      width: Math.round(Math.max(118, text + (database ? 34 : 62))),
      height: important ? 62 : 52,
      className: [
        database
          ? "is-database"
          : node.outside
            ? "is-outside"
            : `is-${node.module?.kind ?? node.kind}`,
        important ? "is-key" : "",
        node.test ? "is-test" : "",
      ].join(" "),
      content: (
        <>
          {database ? null : <Mark node={node} />}
          <span className="code-words">
            <strong>{shown}</strong>
            <small>{about}</small>
          </span>
          {node.outside || !node.size ? null : (
            <span
              className="code-size"
              style={{ width: `${Math.sqrt(node.size / biggest) * 100}%` }}
            />
          )}
        </>
      ),
    };
  });
}

/** The module a file is in: the longest that holds it. */
function moduleOf(file: string, modules: readonly string[]): string {
  let found = "";
  for (const one of modules)
    if (file.startsWith(`${one}/`) && one.length > found.length) found = one;
  return found;
}

const MEMBERS = 7;
const WIDEST = 30;

/** "load(texts)": a member without its types, which the panel has in full. */
function memberText(name: string, signature: string | undefined): string {
  const own = name.split(".").at(-1)!;
  const given = signature && /\(([^]*?)\)/u.exec(signature)?.[1];
  if (given === undefined || given === "") return signature ? `${own}()` : own;
  const names = given
    .split(",")
    .flatMap((part) => /^\s*(?:\.\.\.)?(\w+)\??\s*[:=]/u.exec(part)?.[1] ?? []);
  return `${own}(${names.join(", ")})`;
}

/** Classes as they are drawn in UML: a name, and what each one can do. */
export function classCards(
  boxes: readonly ClassBox[],
  modules: readonly string[] = [],
): CanvasItem[] {
  return boxes.map((box) => {
    const members = box.members.slice(0, MEMBERS);
    const hidden = box.members.length - members.length;
    const lines = members.map(({ name, signature }) =>
      shorten(memberText(name, signature), WIDEST),
    );
    const title = shorten(box.name, WIDEST);
    const height =
      48 + (lines.length ? 15 + lines.length * 19 + (hidden ? 19 : 0) : 0);
    return {
      id: box.id,
      group: moduleOf(box.file, modules),
      label: `${box.id}${box.doc ? `\n${box.doc}` : ""}`,
      width: Math.round(
        Math.max(
          140,
          roomFor(title) * 9 + 26,
          ...lines.map((line) => line.length * 7 + 28),
        ),
      ),
      height,
      className: `is-class is-${box.kind}`,
      content: (
        <>
          <span className="code-words">
            <small>{symbolWord(box.kind)}</small>
            <strong>{title}</strong>
          </span>
          {lines.length ? (
            <span className="code-members">
              {lines.map((line, index) => (
                <span key={index}>{line}</span>
              ))}
              {hidden ? <small>{t`y ${groupDigits(hidden)} más`}</small> : null}
            </span>
          ) : null}
        </>
      ),
    };
  });
}
