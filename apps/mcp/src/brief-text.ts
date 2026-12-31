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
  lookAtOriginal?: string;
  supersededBy?: Array<{ documentId: string; title: string }>;
  rank?: number;
  warnings?: string[];
  before?: string;
  after?: string;
  excerpt: string;
}

const oneLine = (text: string) => text.split(/\s+/u).join(" ").trim();

interface BriefTextResponse {
  view: "BRIEF";
  asOf?: { revision: string; committedAt: string };
  retrievalOutcome: string;
  degraded?: boolean;
  warnings?: string[];
  noAnswer?: unknown;
  hits: BriefTextHit[];
  exploratoryHits?: BriefTextHit[];
  history?: Array<{
    id: string;
    title: string;
    happenedAt: string;
    writtenBy: { name: string; person: string };
    excerpt: string;
  }>;
}

const LOOK_AT: Readonly<Record<string, string>> = {
  PICTURE: "it is a picture",
  NO_TEXT: "no text could be read in it",
  READ_WITH_DOUBTS: "part of its text was read with doubts",
  MORE_THAN_TEXT: "the page shows something that its text does not say",
};

const QUIET_SCREENING = new Set(["CLEAR", "NOT_SCREENED"]);

function hitLines(
  label: string,
  hit: BriefTextHit,
  shared: ReadonlySet<string>,
): string[] {
  const facts = [hit.trust];
  if (hit.supersededBy?.length)
    facts.push(
      `NO LONGER IN FORCE, replaced by ${hit.supersededBy
        .map(({ title, documentId }) => `"${title}" (doc ${documentId})`)
        .join(" and ")}`,
    );
  else if (hit.lifecycle !== "ACTIVE") facts.push(hit.lifecycle);
  if (hit.screening && !QUIET_SCREENING.has(hit.screening))
    facts.push(
      `screening ${hit.screening}` +
        (hit.screeningReason ? ` (${hit.screeningReason})` : ""),
    );
  if (hit.lookAtOriginal)
    facts.push(
      `${LOOK_AT[hit.lookAtOriginal] ?? "the text may not be enough"}: look at it with akp_view_source_page`,
    );
  const own = (hit.warnings ?? []).filter((warning) => !shared.has(warning));
  if (own.length) facts.push(`warnings ${own.join(",")}`);
  // A heading path usually repeats the document title; say it once.
  let section = hit.section ?? "";
  while (section === hit.title || section.startsWith(`${hit.title} > `))
    section = section.slice(hit.title.length + 3);
  if (section) section = ` > ${section}`;
  return [
    `[${label}] ${hit.title}${section} | ${hit.path} | doc ${hit.documentId}` +
      (hit.unitId ? ` unit ${hit.unitId}` : "") +
      ` | ${facts.join(" | ")}`,
    ...(hit.before ? [`  (right before) ${oneLine(hit.before)}`] : []),
    `  ${oneLine(hit.excerpt)}`,
    ...(hit.after ? [`  (right after) ${oneLine(hit.after)}`] : []),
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
  if (response.asOf)
    head.push(
      `as of ${response.asOf.committedAt} (revision ${response.asOf.revision.slice(0, 12)})`,
    );
  if (response.degraded) head.push("degraded");
  if (response.warnings?.length)
    head.push(`warnings ${response.warnings.join(",")}`);
  // A warning every hit carries is stated once, not on each hit.
  const all = [...response.hits, ...(response.exploratoryHits ?? [])];
  const shared = new Set(
    all.length > 1
      ? (all[0]!.warnings ?? []).filter((warning) =>
          all.every((hit) => hit.warnings?.includes(warning)),
        )
      : [],
  );
  if (shared.size) head.push(`every hit ${[...shared].join(",")}`);
  const lines = [head.join(" | ")];
  if (response.noAnswer)
    lines.push(`noAnswer ${JSON.stringify(response.noAnswer)}`);
  // Best first; the label says which ones the check confirmed.
  [
    ...response.hits.map((hit, index) => ({ hit, label: `hit ${index + 1}` })),
    ...(response.exploratoryHits ?? []).map((hit, index) => ({
      hit,
      label: `exploratory ${index + 1}`,
    })),
  ]
    .map((entry, order) => ({ ...entry, place: entry.hit.rank ?? order + 1 }))
    .sort((left, right) => left.place - right.place)
    .forEach(({ hit, label }) => lines.push(...hitLines(label, hit, shared)));
  if (response.history?.length) {
    lines.push(
      "From the project history, not approved: what was done before. Read it whole with akp_history.",
    );
    for (const {
      id,
      title,
      happenedAt,
      writtenBy,
      excerpt,
    } of response.history)
      lines.push(
        `[history] ${title} | ${happenedAt.slice(0, 10)} | ${writtenBy.name} | entry ${id}`,
        `  ${excerpt.split(/\s+/u).join(" ").trim()}`,
      );
  }
  return lines.join("\n");
}
