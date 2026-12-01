// Read-only inventory of runtime names that carry evaluation or iteration
// labels (stage S2, experiment G<n>, baseline K42, SUFF, PR or issue
// numbers). It proposes a label-free name and marks collisions; it never
// renames anything. Usage:
//   node scripts/report-iteration-label-names.mjs > .work/iteration-label-names.json
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const root = path.resolve(import.meta.dirname, "..");

const tracked = execFileSync("git", ["ls-files", "-z", "apps", "packages"], {
  cwd: root,
  encoding: "utf8",
})
  .split("\0")
  .filter((file) => /\.(?:[cm]?[jt]sx?|py)$/.test(file))
  .filter((file) => !file.endsWith(".d.ts"));

const isTest = (file) =>
  /(\/test\/|\/tests\/|\.test\.|\.spec\.|\/fixtures\/)/.test(file);
const isRuntime = (file) =>
  /^(apps|packages)\/[^/]+\/(?:src|app)\//.test(file) && !isTest(file);

// A label is a whole camel/snake segment, never a substring of a word.
const LABEL =
  /(?:S2|G\d{2,3}|K42|SUFF|Suff|PR\d+|Pr\d+|ISSUE\d+|Issue\d+)(?=[A-Z_]|$)/;
const segments = (name) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1\u0000$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1\u0000$2")
    .split(/[\u0000_]/)
    .filter(Boolean);
const isLabel = (segment) =>
  /^(?:S2|s2|G\d{2,3}|g\d{2,3}|K42|k42|PR\d+|pr\d+|Issue\d+|issue\d+|ISSUE\d+)$/.test(
    segment,
  );
const sufficiency = (segment) =>
  segment === "SUFF"
    ? "SUFFICIENCY"
    : /^suff$/i.test(segment)
      ? segment[0] + "ufficiency"
      : segment;

function hasLabel(name) {
  return segments(name).some(
    (segment) => isLabel(segment) || /^suff$/i.test(segment),
  );
}

function proposeIdentifier(name) {
  const upperSnake = /^[A-Z0-9_]+$/.test(name) && name.includes("_");
  const kept = segments(name)
    .filter((segment) => !isLabel(segment))
    .map(sufficiency);
  if (!kept.length) return null;
  if (upperSnake) return kept.map((s) => s.toUpperCase()).join("_");
  const pascal = /^[A-Z]/.test(name);
  const joined = kept
    .map((s, i) =>
      i === 0 && !pascal
        ? s[0].toLowerCase() + s.slice(1)
        : s[0].toUpperCase() + s.slice(1),
    )
    .join("");
  return joined;
}

function proposeFile(file) {
  const dir = path.posix.dirname(file);
  const base = path.posix.basename(file);
  const next = base
    .split(/([-_.])/)
    .filter((part, i, all) => {
      if (!isLabel(part)) return true;
      return false;
    })
    .join("")
    .replace(/^[-_]+/, "")
    .replace(/([-_])\1+/g, "$1")
    .replace(/[-_](\.)/g, "$1");
  return next === base ? null : dir + "/" + next;
}

function identifiers(file, source) {
  const names = new Set();
  const strings = new Set();
  if (file.endsWith(".py")) {
    for (const match of source.matchAll(/\b[A-Za-z_][A-Za-z0-9_]*\b/g))
      names.add(match[0]);
    return { names, strings };
  }
  // A full parse is required: a bare scanner cannot tell regex literals
  // from division or resume after template substitutions.
  const tree = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    false,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const visit = (node) => {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node))
      names.add(node.text);
    else if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node)
    )
      strings.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return { names, strings };
}

const allNames = new Set();
const labelled = new Map();
const contractStrings = new Map();
for (const file of tracked) {
  const source = readFileSync(path.join(root, file), "utf8");
  const { names, strings } = identifiers(file, source);
  for (const name of names) {
    allNames.add(name);
    if (!isRuntime(file) || !LABEL.test(name) || !hasLabel(name)) continue;
    if (!labelled.has(name)) labelled.set(name, new Set());
    labelled.get(name).add(file);
  }
  if (!isRuntime(file)) continue;
  for (const value of strings) {
    if (
      !/(?:^|[^A-Za-z0-9])(?:s2|S2|G\d{2,3}|K42)(?:[^A-Za-z0-9]|$)/.test(value)
    )
      continue;
    if (value.length > 120 || /\s/.test(value)) continue;
    if (!contractStrings.has(value)) contractStrings.set(value, new Set());
    contractStrings.get(value).add(file);
  }
}

const trackedSet = new Set(tracked);
const files = tracked
  .filter(
    (file) =>
      isLabel(path.posix.basename(file).split(/[-_.]/)[0]) ||
      path.posix.basename(file).split(/[-_.]/).some(isLabel),
  )
  .map((file) => {
    const proposed = proposeFile(file);
    return {
      file,
      kind: isRuntime(file) ? "RUNTIME" : isTest(file) ? "TEST" : "OTHER",
      proposed,
      collision: proposed ? trackedSet.has(proposed) : false,
    };
  });

const identifierRows = [...labelled]
  .map(([name, where]) => {
    const proposed = proposeIdentifier(name);
    return {
      name,
      proposed,
      status: !proposed
        ? "NEEDS_MANUAL_NAME"
        : allNames.has(proposed)
          ? "COLLIDES_WITH_EXISTING_NAME"
          : "RULE_PROPOSAL",
      files: [...where].sort(),
    };
  })
  .sort((a, b) => a.name.localeCompare(b.name));

const byStatus = {};
for (const row of identifierRows)
  byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;

process.stdout.write(
  JSON.stringify(
    {
      schema: "akp.iteration-label-names.v1",
      method:
        "TypeScript AST identifiers (regex for Python) in tracked runtime sources under apps/*/src|app and packages/*/src, excluding tests and fixtures. A label is a whole camel or snake segment: S2, G<nn>, K42, SUFF, PR<n>, Issue<n>.",
      disclaimer:
        "Proposals are mechanical label removal. Read every caller, export, persisted value and frozen receipt before renaming. String values are contracts (error codes, schema ids, flags, routes) and are listed separately.",
      labelledIdentifierCount: identifierRows.length,
      identifierStatus: byStatus,
      labelledFileCount: files.length,
      labelledRuntimeFileCount: files.filter((f) => f.kind === "RUNTIME")
        .length,
      contractStringCount: contractStrings.size,
      files,
      identifiers: identifierRows,
      contractStrings: [...contractStrings]
        .map(([value, where]) => ({ value, files: [...where].sort() }))
        .sort((a, b) => a.value.localeCompare(b.value)),
    },
    null,
    2,
  ) + "\n",
);
