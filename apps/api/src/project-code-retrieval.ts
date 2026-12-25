import {
  purposesPath,
  type CodeMapIndex,
  type MapSymbol,
} from "@akp/code-map/server";
import { projectCodeGraphIdentity } from "@akp/contracts";
import { observeProviderCall } from "@akp/observability";
import {
  documentsNaming,
  listMappedProjects,
  pathMatchesVaultPrefix,
  readActiveDocument,
  type Postgres,
} from "@akp/postgres";
import type { CodeChannelCandidate } from "@akp/retrieval-engine";
import { codeMapIndex } from "./code-map-indexes.js";

export interface ProjectCodeRetrieval {
  projectId: string;
  available: boolean;
  /**
   * Reads the project's map for the request's query. Callers invoke it only
   * when the plan selected the `code` channel, so an ordinary document
   * question never touches code. The result is memoized.
   */
  loadCandidates: () => Promise<CodeChannelCandidate[]>;
  revision: string | null;
  sourceRevision: string | null;
  warnings: string[];
}

/**
 * A failed deferred lookup keeps the response of an eager one: 404 with the
 * failure's code. The server error handler reads `statusCode` and `code`.
 */
export class ProjectCodeRetrievalError extends Error {
  readonly statusCode = 404;
  readonly code: string;

  constructor(cause: unknown) {
    const code =
      cause instanceof Error && /^[A-Z][A-Z0-9_:-]{1,80}$/.test(cause.message)
        ? cause.message
        : "PROJECT_CODE_NOT_FOUND_OR_UNAUTHORIZED";
    super(code, { cause });
    this.name = "ProjectCodeRetrievalError";
    this.code = code;
  }
}

const SYMBOLS = 8;
const DOCUMENTS = 5;
const FACTS = 8;
const FACTS_EACH = 4;

/** Symbols the question names; plain words count only when no name does. */
function namedSymbols(index: CodeMapIndex, query: string): MapSymbol[] {
  const names = query.match(/[A-Za-z_$][\w$]+/gu) ?? [];
  const written = (name: string) => /[a-z\d][A-Z]|[_$\d]/u.test(name);
  const matching = (wanted: readonly string[]) => {
    const known = new Set(wanted.map((name) => name.toLowerCase()));
    return known.size === 0
      ? []
      : index.map.symbols.filter(({ name }) =>
          known.has(name.split(".").at(-1)!.toLowerCase()),
        );
  };
  const found = matching(names.filter(written));
  return (found.length ? found : matching(names))
    .sort(
      (left, right) =>
        right.rank - left.rank || left.id.localeCompare(right.id),
    )
    .slice(0, SYMBOLS);
}

/** What the map says about the places a question names, with where it is. */
function codeFacts(index: CodeMapIndex, query: string, repository: string) {
  const { commit } = index.map;
  const facts = new Set<string>();
  const citations = new Set<string>();
  const names = new Set<string>();
  const cite = (file: string, line?: number, symbol?: string) =>
    citations.add(
      `code:${repository}@${commit}:${file}${line ? `:${line}` : ""}${symbol ? `#${symbol}` : ""}`,
    );
  const state = (fact: string) => facts.add(`${fact} @ ${commit}`);
  const symbols = namedSymbols(index, query);
  const files = index.map.files
    .filter(({ path }) => query.toLowerCase().includes(path.toLowerCase()))
    .slice(0, FACTS_EACH);
  for (const symbol of symbols) {
    names.add(symbol.name).add(symbol.file);
    cite(symbol.file, symbol.line, symbol.name);
    const { uses, usedBy } = index.symbol(symbol);
    if (!uses.length && !usedBy.length) state(`code:symbol ${symbol.name}`);
    for (const { symbol: used, kind } of uses.slice(0, FACTS_EACH)) {
      state(`code:path ${symbol.name} --${kind}--> ${used.name}`);
      cite(used.file, used.line, used.name);
    }
    for (const place of usedBy.slice(0, FACTS_EACH)) {
      state(
        `code:path ${symbol.name} <--used by-- ${place.within ?? place.file}`,
      );
      cite(place.file, place.lines[0], place.within);
    }
  }
  for (const { path } of files) {
    names.add(path);
    cite(path);
    const main = index.important(path, FACTS_EACH).map(({ name }) => name);
    state(`code:file ${path}${main.length ? ` holds ${main.join(", ")}` : ""}`);
    for (const user of index.importersOf(path).slice(0, FACTS_EACH))
      state(`code:path ${path} <--used by-- ${user}`);
  }
  return {
    names: [...names],
    facts: [...facts].slice(0, FACTS),
    citations: [...citations].sort(),
  };
}

/**
 * Whether a project's code can be asked for this request. Only which map is
 * in use is read here; the map itself waits for `loadCandidates`, which gives
 * the approved documents that name that code, with what the map says of it.
 */
export async function resolveProjectCodeRetrieval(
  db: Postgres,
  input: {
    spaceId: string;
    vaultIds: readonly string[];
    projectId?: string;
    query: string;
    graphScopes: ReadonlyArray<{ vaultId: string; pathPrefix: string | null }>;
    pathAuthorizer: (path: string, vaultId?: string) => boolean;
  },
  indexOf: typeof codeMapIndex = codeMapIndex,
): Promise<ProjectCodeRetrieval | null> {
  const { projectId, pathAuthorizer } = input;
  if (!projectId) return null;
  const project = (await listMappedProjects(db, input.vaultIds)).find(
    ({ id, spaceId }) => id === projectId && spaceId === input.spaceId,
  );
  const place = `projects/${project?.slug}`;
  if (
    !project ||
    !pathAuthorizer(place, project.vaultId) ||
    !input.graphScopes.some(
      ({ vaultId, pathPrefix }) =>
        vaultId === project.vaultId &&
        pathMatchesVaultPrefix(place, pathPrefix),
    )
  )
    throw new Error("PROJECT_CODE_NOT_FOUND_OR_UNAUTHORIZED");
  const { map, vaultId, slug } = project;
  if (!map)
    return {
      projectId,
      available: false,
      loadCandidates: () => Promise.resolve([]),
      revision: null,
      sourceRevision: null,
      warnings: ["CODE_MAP_MISSING"],
    };

  const lookup = async (): Promise<CodeChannelCandidate[]> => {
    const { names, facts, citations } = codeFacts(
      await indexOf(db, map.id),
      input.query,
      projectCodeGraphIdentity(vaultId, slug).repository,
    );
    if (!facts.length) return [];
    const open = (
      await documentsNaming(db, { vaultId, names, limit: 20 })
    ).filter(({ path }) => pathAuthorizer(path, vaultId));
    if (!open.length) {
      const purposes = await readActiveDocument(db, {
        vaultId,
        path: purposesPath(slug),
      });
      if (purposes && pathAuthorizer(purposes.path, vaultId))
        open.push(purposes);
    }
    return open.slice(0, DOCUMENTS).map(({ id, revision }) => ({
      id,
      documentRevision: revision,
      reason: facts.join(" | "),
      supportText: facts.join("\n"),
      citations,
    }));
  };
  let loaded: Promise<CodeChannelCandidate[]> | undefined;
  return {
    projectId,
    available: true,
    loadCandidates: () =>
      (loaded ??= observeProviderCall(
        "code-graph",
        "project-code-map",
        lookup,
      ).catch((error: unknown) => {
        throw new ProjectCodeRetrievalError(error);
      })),
    revision: map.id,
    sourceRevision: map.commit,
    warnings: [],
  };
}
