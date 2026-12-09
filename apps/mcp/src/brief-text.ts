/**
 * Renders a BRIEF search response as plain text lines for an agent. JSON keys
 * and quoting are repeated on every hit; lines carry the same identities and
 * facts with roughly a third fewer characters. Defaults (an active lifecycle,
 * a clear or unscreened source, no warnings) are left out; anything else is
 * stated on the hit's line.
 */
interface BriefTextHit {
  documentId: string;
  unitId?: string;
  title: string;
  path: string;
  section?: string;
  trust: string;
  lifecycle: string;
  screening?: string;
  screeningReason?: string;
  warnings?: string[];
  excerpt: string;
}

interface BriefTextResponse {
  view: "BRIEF";
  retrievalOutcome: string;
  degraded?: boolean;
  warnings?: string[];
  noAnswer?: unknown;
  hits: BriefTextHit[];
  exploratoryHits?: BriefTextHit[];
}

const QUIET_SCREENING = new Set(["CLEAR", "NOT_SCREENED"]);

function hitLines(label: string, hit: BriefTextHit): string[] {
  const facts = [hit.trust];
  if (hit.lifecycle !== "ACTIVE") facts.push(hit.lifecycle);
  if (hit.screening && !QUIET_SCREENING.has(hit.screening))
    facts.push(
      `screening ${hit.screening}` +
        (hit.screeningReason ? ` (${hit.screeningReason})` : ""),
    );
  if (hit.warnings?.length) facts.push(`warnings ${hit.warnings.join(",")}`);
  // A heading path usually repeats the document title; say it once.
  let section = hit.section ?? "";
  while (section === hit.title || section.startsWith(`${hit.title} > `))
    section = section.slice(hit.title.length + 3);
  if (section) section = ` > ${section}`;
  return [
    `[${label}] ${hit.title}${section} | ${hit.path} | doc ${hit.documentId}` +
      (hit.unitId ? ` unit ${hit.unitId}` : "") +
      ` | ${facts.join(" | ")}`,
    `  ${hit.excerpt.split(/\s+/u).join(" ").trim()}`,
  ];
}

export function isBriefSearchResponse(
  value: unknown,
): value is BriefTextResponse {
  return (
    !!value &&
    typeof value === "object" &&
    (value as { view?: unknown }).view === "BRIEF" &&
    Array.isArray((value as { hits?: unknown }).hits)
  );
}

export function briefSearchText(response: BriefTextResponse): string {
  const head = [`outcome ${response.retrievalOutcome}`];
  if (response.degraded) head.push("degraded");
  if (response.warnings?.length)
    head.push(`warnings ${response.warnings.join(",")}`);
  const lines = [head.join(" | ")];
  if (response.noAnswer)
    lines.push(`noAnswer ${JSON.stringify(response.noAnswer)}`);
  response.hits.forEach((hit, index) =>
    lines.push(...hitLines(`hit ${index + 1}`, hit)),
  );
  (response.exploratoryHits ?? []).forEach((hit, index) =>
    lines.push(...hitLines(`exploratory ${index + 1}`, hit)),
  );
  return lines.join("\n");
}
