import type { CodeMapIndex, Place, SymbolBrief } from "./query.js";

/**
 * The answers as an assistant reads them: one line per thing, always with the
 * place to open. Long lists are cut to spare the reader; what is left out is
 * counted, and `all` brings it.
 */
const at = ({ file, line, end }: SymbolBrief) =>
  `${file}:${line}${end > line ? `-${end}` : ""}`;

const lineList = (lines: readonly number[], all: boolean) =>
  !all && lines.length > 12
    ? `${lines.slice(0, 12).join(",")} and ${lines.length - 12} more`
    : lines.join(",");

function byFile(places: readonly Place[], all: boolean): string[] {
  const files = new Map<string, Place[]>();
  for (const place of places)
    files.set(place.file, [...(files.get(place.file) ?? []), place]);
  return [...files].map(
    ([file, inside]) =>
      `  ${file}: ${inside
        .map(
          ({ within, lines }) =>
            `${within ? `${within} ` : ""}${lineList(lines, all)}`,
        )
        .join("; ")}`,
  );
}

const cut = (
  lines: readonly string[],
  limit: number,
  what: string,
  all: boolean,
) =>
  !all && lines.length > limit
    ? [
        ...lines.slice(0, limit),
        `  … ${lines.length - limit} more ${what} (ask with all to see them)`,
      ]
    : lines;

const line = (symbol: SymbolBrief) =>
  `${symbol.signature ?? `${symbol.kind} ${symbol.name}`} — ${at(symbol)}${symbol.doc ? ` — ${symbol.doc}` : ""}`;

export interface Purpose {
  /** What a person approved, or is waiting for one. */
  text: string;
  approved: boolean;
}

export function overviewText(
  index: CodeMapIndex,
  purposes: ReadonlyMap<string, Purpose> = new Map(),
  tokens = 2_000,
): string {
  const { map } = index;
  const head = [
    `${map.repository} at ${map.commit.slice(0, 10)}${map.dirty ? " with uncommitted changes" : ""}`,
    `${map.files.length} files, ${map.symbols.length} symbols: ${map.languages
      .map(({ name, lines }) => `${name} ${lines} lines`)
      .join(", ")}`,
    `Built with: ${map.technologies
      .filter(({ kind }) => kind === "framework" || kind === "database")
      .map(({ name, version }) => (version ? `${name} ${version}` : name))
      .slice(0, 16)
      .join(", ")}`,
    ...(map.gaps.length
      ? [`Not in the map: ${map.gaps.slice(0, 5).join(" ")}`]
      : []),
    "",
  ];
  const modules = [...map.modules].sort(
    (left, right) => right.lines - left.lines,
  );
  // The same map with fewer names, until it fits what the reader can spend.
  for (let names = 5; ; names -= 1) {
    const body = modules.map((module) => {
      const purpose = purposes.get(module.id);
      const why = purpose
        ? `${purpose.text}${purpose.approved ? "" : " (not approved yet)"}`
        : module.description;
      const main = index
        .important(module.id, Math.max(names, 0))
        .map(({ name, file, line: start }) => `${name} ${file}:${start}`);
      return [
        `${module.id} (${module.kind}, ${module.files} files, ${module.lines} lines)${why ? `: ${why}` : ""}`,
        ...(module.dependsOn.length
          ? [
              `  uses ${module.dependsOn
                .slice(0, 8)
                .map(({ id }) => id)
                .join(", ")}`,
            ]
          : []),
        ...(main.length ? [`  main: ${main.join("; ")}`] : []),
      ].join("\n");
    });
    const text = [...head, ...body].join("\n");
    if (text.length / 4 <= tokens || names <= 0) return text;
  }
}

/**
 * How far to trust a list of uses. Without it a careful reader looks for them
 * all again, and one in a hurry believes a list that has holes.
 */
function certainty(index: CodeMapIndex, paths: readonly string[]): string {
  const names = new Set(paths.map((path) => index.files.get(path)?.language));
  const loose = index.map.languages.filter(
    ({ name, reading }) => reading === "names" && names.has(name),
  );
  return loose.length
    ? `${loose.map(({ name }) => name).join(", ")} is read by names, without types: some uses may be missing, search for the name too`
    : `resolved with types at ${index.map.commit.slice(0, 10)}${index.map.dirty ? " with uncommitted changes" : ""}: namesakes are already left out and there is no need to search again; only uses by a string or through "any" can be missing`;
}

export function symbolText(
  index: CodeMapIndex,
  id: string,
  all = false,
): string {
  const report = index.symbol(index.symbols.get(id)!);
  const code = report.usedBy.filter(({ test }) => !test);
  const tests = report.usedBy.filter(({ test }) => test);
  return [
    line(report),
    ...(report.fulfils.length
      ? [
          `fulfils: ${report.fulfils.map((one) => `${one.name} ${at(one)}`).join("; ")}`,
        ]
      : []),
    ...(report.fulfilledBy.length
      ? [
          `also fulfilled by (change together):`,
          ...byFile(
            report.fulfilledBy.map(({ file, line: start, name }) => ({
              file,
              lines: [start],
              within: name,
            })),
            all,
          ),
        ]
      : []),
    ...(report.members.length
      ? ["members:", ...report.members.map((member) => `  ${line(member)}`)]
      : []),
    code.length ? "used by:" : "used by: nobody outside tests",
    ...byFile(code, all),
    ...(tests.length ? ["tests:", ...byFile(tests, all)] : []),
    certainty(index, [report.file]),
    ...(report.uses.length
      ? [
          "leans on:",
          ...cut(
            report.uses.map(({ symbol }) => `  ${symbol.name} ${at(symbol)}`),
            20,
            "of its own",
            all,
          ),
        ]
      : []),
  ].join("\n");
}

export function choicesText(found: readonly SymbolBrief[]): string {
  return [
    `${found.length} things share that name. Ask again with one of these:`,
    ...cut(
      found.map(
        ({ id, kind, line: start }) => `  ${id} (${kind}, line ${start})`,
      ),
      25,
      "with that name",
      false,
    ),
  ].join("\n");
}

export function searchText(found: readonly SymbolBrief[]): string {
  return found.length
    ? found.map(line).join("\n")
    : "Nothing in the map matches. Search the files themselves.";
}

export function fileText(
  index: CodeMapIndex,
  path: string,
  all = false,
): string {
  const file = index.files.get(path)!;
  const importers = index.importersOf(path);
  return [
    `${path} (${file.language}, ${file.lines} lines, in ${file.module})${file.doc ? `: ${file.doc}` : ""}`,
    ...(file.libraries.length
      ? [`libraries: ${file.libraries.join(", ")}`]
      : []),
    ...index.symbolsOf(path).map((symbol) => `  ${line(index.brief(symbol))}`),
    importers.length ? "used by:" : "used by: nobody",
    ...cut(
      importers.map((one) => `  ${one}`),
      40,
      "files",
      all,
    ),
  ].join("\n");
}

/** The nearest tests by name; the ones that only pass by, as a number. */
function testLines(
  tests: ReadonlyArray<{ file: string; distance: number }>,
  all: boolean,
): string[] {
  if (!tests.length) return ["no test reaches it"];
  const nearest = Math.max(tests[0]!.distance, 1);
  const near = all
    ? tests
    : tests.filter(({ distance }) => distance <= nearest);
  return [
    "tests to run:",
    ...cut(
      near.map(({ file }) => `  ${file}`),
      15,
      "as near",
      all,
    ),
    ...(tests.length > near.length
      ? [`  and ${tests.length - near.length} that reach it from further away`]
      : []),
  ];
}

export function impactText(
  index: CodeMapIndex,
  references: readonly string[],
  all = false,
): string {
  const report = index.impact(references);
  if (!report.changed.length)
    return `Not in the map: ${report.unknown.join(", ")}`;
  return [
    `changes: ${cut(
      report.changed.map((symbol) => `${symbol.name} ${at(symbol)}`),
      12,
      "symbols",
      all,
    ).join("; ")}`,
    ...(report.unknown.length
      ? [`not in the map: ${report.unknown.join(", ")}`]
      : []),
    report.direct.length ? "to review with it:" : "nobody uses it directly",
    ...byFile(
      report.direct.filter(({ test }) => !test),
      all,
    ),
    ...(report.direct.some(({ test }) => test)
      ? [
          "tests that name it:",
          ...byFile(
            report.direct.filter(({ test }) => test),
            all,
          ),
        ]
      : []),
    ...(report.indirect.length
      ? [
          "further away:",
          ...cut(
            report.indirect.map(
              ({ file, distance }) => `  ${file} (${distance} steps)`,
            ),
            25,
            "files",
            all,
          ),
        ]
      : []),
    ...testLines(report.tests, all),
    certainty(
      index,
      report.changed.map(({ file }) => file),
    ),
  ].join("\n");
}

export function pathText(way: readonly SymbolBrief[] | null): string {
  return way
    ? way
        .map((step, position) => `${position + 1}. ${step.name} ${at(step)}`)
        .join("\n")
    : "No way from one to the other in the map.";
}

const id = (text: string) => text.replace(/\W+/gu, "_");
const quoted = (text: string) => text.replaceAll('"', "'");

/** Diagrams as text, for a document or an assistant to draw. */
export function classMermaid(
  index: CodeMapIndex,
  prefix: string,
  all = false,
): string {
  const { boxes, lines } = index.classes(prefix, all ? undefined : 40);
  const arrow = {
    extends: "--|>",
    implements: "..|>",
    calls: "-->",
    uses: "..>",
    imports: "..>",
  } as const;
  return [
    "classDiagram",
    ...boxes.flatMap((box) => [
      `class ${id(box.id)}["${box.name}"] {`,
      ...(box.kind === "class" ? [] : [`  <<${box.kind}>>`]),
      ...box.members
        .slice(0, all ? undefined : 12)
        .map(({ name }) => `  ${name.split(".").at(-1)}()`),
      "}",
    ]),
    ...lines.map(
      ({ from, to, kind }) => `${id(from)} ${arrow[kind]} ${id(to)}`,
    ),
  ].join("\n");
}

export function moduleMermaid(
  index: CodeMapIndex,
  purposes: ReadonlyMap<string, Purpose> = new Map(),
): string {
  const { map } = index;
  const databases = map.technologies.filter(({ kind }) => kind === "database");
  return [
    "C4Container",
    `title ${quoted(map.repository)}`,
    ...map.modules.map((module) => {
      const why = purposes.get(module.id)?.text ?? module.description ?? "";
      const form = module.kind === "application" ? "Container" : "Component";
      return `${form}(${id(module.id)}, "${module.id}", "${module.languages.join(", ")}", "${quoted(why)}")`;
    }),
    ...databases.map(
      ({ name }) => `ContainerDb(${id(`db ${name}`)}, "${name}")`,
    ),
    ...map.modules.flatMap((module) =>
      module.dependsOn.map(
        (target) => `Rel(${id(module.id)}, ${id(target.id)}, "${target.uses}")`,
      ),
    ),
    ...databases.flatMap(({ name, modules }) =>
      modules.map((module) => `Rel(${id(module)}, ${id(`db ${name}`)}, "")`),
    ),
  ].join("\n");
}
