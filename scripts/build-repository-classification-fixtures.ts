/**
 * Builds the document-classification fixture set from this repository's own
 * documentation. The gold kind of every document is the folder it already
 * lives in, never a reviewer's judgement:
 *
 *   docs/adr/*.md                              architecture-decision
 *   docs/runbooks/*.md                         operational-runbook
 *   docs/guides/*.md                           user-guide
 *   docs/security/*.md                         security-analysis
 *   docs/architecture/*.md (top level only)    architecture-design
 *   docs/architecture/archive/*.md,
 *   docs/assurance/**\/*.md                    evaluation-record
 *
 * Paths are sorted; every third one is DEV, the rest HOLDOUT.
 *
 *   tsx scripts/build-repository-classification-fixtures.ts
 *
 * writes evals/generic/document-classification/repository-fixtures.json.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const OUTPUT = "evals/generic/document-classification/repository-fixtures.json";
const TEXT_LIMIT = 2_500;

const FOLDERS: Array<{ dir: string; kind: string; recursive: boolean }> = [
  { dir: "docs/adr", kind: "architecture-decision", recursive: false },
  { dir: "docs/runbooks", kind: "operational-runbook", recursive: false },
  { dir: "docs/guides", kind: "user-guide", recursive: false },
  { dir: "docs/security", kind: "security-analysis", recursive: false },
  { dir: "docs/architecture", kind: "architecture-design", recursive: false },
  {
    dir: "docs/architecture/archive",
    kind: "evaluation-record",
    recursive: false,
  },
  { dir: "docs/assurance", kind: "evaluation-record", recursive: true },
];

async function markdownFiles(dir: string, recursive: boolean) {
  const entries = await readdir(path.join(ROOT, dir), { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const relative = `${dir}/${entry.name}`;
    if (entry.isFile() && entry.name.endsWith(".md")) files.push(relative);
    else if (entry.isDirectory() && recursive)
      files.push(...(await markdownFiles(relative, true)));
  }
  return files;
}

function withoutFrontMatter(markdown: string): string {
  const text = markdown.replace(/^﻿/u, "").replace(/\r\n/gu, "\n");
  const match = /^---\n[\s\S]*?\n---\n/u.exec(text);
  return (match ? text.slice(match[0].length) : text).trim();
}

/** The first ~2,500 characters, cut at a whitespace boundary. */
function excerpt(body: string): string {
  if (body.length <= TEXT_LIMIT) return body;
  const cut = body.slice(0, TEXT_LIMIT);
  const boundary = cut.search(/\s\S*$/u);
  return (boundary > TEXT_LIMIT * 0.8 ? cut.slice(0, boundary) : cut).trimEnd();
}

const SPANISH = new Set(
  "el la los las del que y en por para con una es se no como pero sus más este esta".split(
    " ",
  ),
);
const ENGLISH = new Set(
  "the of and to in is for that with on are be this as it by not or from".split(
    " ",
  ),
);

/** Spanish when its common words outnumber English ones; English otherwise. */
function language(text: string): "en" | "es" {
  let es = 0;
  let en = 0;
  for (const word of text.toLowerCase().match(/\p{L}+/gu) ?? []) {
    if (SPANISH.has(word)) es += 1;
    if (ENGLISH.has(word)) en += 1;
  }
  return es > en ? "es" : "en";
}

const gold = new Map<string, string>();
for (const folder of FOLDERS)
  for (const file of await markdownFiles(folder.dir, folder.recursive))
    gold.set(file, folder.kind);

const paths = [...gold.keys()].sort();
const fixtures = [];
for (const [index, file] of paths.entries()) {
  const body = withoutFrontMatter(
    await readFile(path.join(ROOT, file), "utf8"),
  );
  const heading = /^#{1,6}\s+(.+)$/mu.exec(body);
  const text = excerpt(body);
  fixtures.push({
    id: `repo-${file
      .replace(/^docs\//u, "")
      .replace(/\.md$/u, "")
      .replace(/[^a-z0-9]+/giu, "-")
      .toLowerCase()}`,
    path: file,
    split: index % 3 === 2 ? "DEV" : "HOLDOUT",
    lang: language(text),
    kinds: [gold.get(file)!],
    title: heading ? heading[1]!.trim() : path.basename(file, ".md"),
    text,
  });
}

await writeFile(
  path.join(ROOT, OUTPUT),
  `${JSON.stringify(fixtures, null, 2)}\n`,
);
const counts: Record<string, Record<string, number>> = {};
for (const fixture of fixtures) {
  const kind = (counts[fixture.kinds[0]!] ??= { DEV: 0, HOLDOUT: 0 });
  kind[fixture.split] = (kind[fixture.split] ?? 0) + 1;
}
console.log(`${fixtures.length} fixtures -> ${OUTPUT}`);
console.log(JSON.stringify(counts, null, 1));
