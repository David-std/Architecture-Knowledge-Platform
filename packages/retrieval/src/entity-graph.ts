/**
 * Entity graph retrieval (HippoRAG-style): entity nodes and fact edges are
 * projected from approved `entity_relations` frontmatter ("subject | relation
 * | object"), and every entity is linked to the knowledge units whose text
 * mentions it. A query is linked to entity nodes by their names, and
 * Personalized PageRank from the linked entities ranks passages.
 *
 * Every rule here is a representation rule: Unicode NFC, locale-stable case
 * folding and Unicode letter/number tokenization. No vocabulary, aliases or
 * thresholds tied to a corpus are involved. The graph is a DERIVED_INDEX: its
 * scores choose candidates to inspect and never establish support.
 */
import {
  personalizedPageRank,
  type PersonalizedPageRankEdge,
  type PersonalizedPageRankNode,
} from "./ppr.js";

/** A name longer than this many tokens is never matched in passage text. */
export const MAX_MENTION_TOKENS = 8;
/** Words longer than this compare by this many leading characters. */
const STEM_LENGTH = 5;

const TOKEN_PATTERN = /[\p{L}\p{M}\p{N}]+/gu;
const LETTER_PATTERN = /\p{L}/u;
const DIGIT_PATTERN = /\p{N}/u;

/** NFC, lower-cased Unicode letter/number runs of a name or text. */
export function entityNameTokens(value: string): string[] {
  return value.normalize("NFC").toLowerCase().match(TOKEN_PATTERN) ?? [];
}

/** Identity of an entity name: its tokens joined by one space. */
export function entityKey(value: string): string {
  return entityNameTokens(value).join(" ");
}

/**
 * A language-neutral stand-in for stemming, shared with BM25: an alphabetic
 * token longer than five characters compares by its first five.
 */
function stem(token: string): string {
  return token.length > STEM_LENGTH && !DIGIT_PATTERN.test(token)
    ? token.slice(0, STEM_LENGTH)
    : token;
}

/** Tokens and stems a candidate entity is looked up by. */
export function entityMatchKeys(names: readonly string[]): string[] {
  const keys = new Set<string>();
  for (const name of names)
    for (const token of entityNameTokens(name)) {
      keys.add(token);
      keys.add(stem(token));
    }
  return [...keys].sort();
}

/**
 * Whether a name may be matched in passage text: it has a letter and at most
 * `MAX_MENTION_TOKENS` tokens. A bare number or amount ("20%", "2024") is
 * still a fact node, but matching it in text would link unrelated passages.
 */
export function mentionableEntityKey(key: string): boolean {
  if (key.length < 2 || !LETTER_PATTERN.test(key)) return false;
  return key.split(" ").length <= MAX_MENTION_TOKENS;
}

export interface EntityRelationStatement {
  subject: string;
  relation: string;
  object: string;
}

/** Parses one "subject | relation | object" line, or null when malformed. */
export function parseEntityRelationLine(
  line: string,
): EntityRelationStatement | null {
  const parts = line.split("|").map((part) => part.replace(/\s+/gu, " "));
  if (parts.length !== 3) return null;
  const [subject, relation, object] = parts.map((part) => part.trim());
  if (!subject || !relation || !object) return null;
  if (!entityKey(subject) || !entityKey(object)) return null;
  if (entityKey(subject) === entityKey(object)) return null;
  return { subject, relation: relation.toLowerCase(), object };
}

/** A named thing, or a defined idea (term, method, theory, principle). */
export type EntityNodeKind = "ENTITY" | "CONCEPT";

export interface EntityDefinitionStatement {
  term: string;
  /** Verbatim definition sentence copied from the document. */
  quote: string;
}

/** Parses one "term | quote" line, or null when malformed. */
export function parseEntityDefinitionLine(
  line: string,
): EntityDefinitionStatement | null {
  const separator = line.indexOf("|");
  if (separator < 0) return null;
  const term = line.slice(0, separator).replace(/\s+/gu, " ").trim();
  const quote = line
    .slice(separator + 1)
    .replace(/\s+/gu, " ")
    .trim();
  if (!entityKey(term) || !quote) return null;
  return { term, quote };
}

export interface EntityGraphSourceDocument {
  id: string;
  revision: string;
  title: string;
  externalId?: string | null;
  aliases?: readonly string[];
  /** Approved `entity_relations` lines. */
  relations: readonly string[];
  /** Approved `entity_concepts`: names this document marks as concepts. */
  concepts?: readonly string[];
  /** Approved `entity_definitions` lines ("term | verbatim quote"). */
  definitions?: readonly string[];
}

export interface ProjectedEntityDefinition {
  quote: string;
  documentId: string;
}

export interface ProjectedEntity {
  key: string;
  kind: EntityNodeKind;
  /**
   * Definition quotes stated by documents, in document order. They become
   * a node's definition only once located verbatim in a source passage.
   */
  definitions: ProjectedEntityDefinition[];
  /** The first surface form in document order. */
  displayName: string;
  /** Other surface forms, and document aliases when the entity names it. */
  aliases: string[];
  matchKeys: string[];
  factCount: number;
}

export interface ProjectedEntityFact {
  subjectKey: string;
  relation: string;
  objectKey: string;
  documentId: string;
  documentRevision: string;
  statement: string;
}

export interface ProjectedEntityGraph {
  entities: ProjectedEntity[];
  facts: ProjectedEntityFact[];
}

/**
 * Entity nodes and fact edges from approved relations. A document's own
 * aliases become aliases of an entity only when the entity names that
 * document (its title or identifier), a structural rule independent of any
 * corpus vocabulary.
 */
export function projectEntityGraph(
  documents: readonly EntityGraphSourceDocument[],
): ProjectedEntityGraph {
  const surfaces = new Map<string, string[]>();
  const concepts = new Set<string>();
  const definitions = new Map<string, ProjectedEntityDefinition[]>();
  const factCounts = new Map<string, number>();
  const facts = new Map<string, ProjectedEntityFact>();
  const addSurface = (key: string, surface: string): void => {
    const list = surfaces.get(key) ?? [];
    if (!list.includes(surface)) list.push(surface);
    surfaces.set(key, list);
  };
  const ordered = [...documents].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );
  for (const document of ordered) {
    for (const line of document.relations) {
      const statement = parseEntityRelationLine(line);
      if (!statement) continue;
      const subjectKey = entityKey(statement.subject);
      const objectKey = entityKey(statement.object);
      addSurface(subjectKey, statement.subject);
      addSurface(objectKey, statement.object);
      const factKey = `${document.id}\u0000${subjectKey}\u0000${statement.relation}\u0000${objectKey}`;
      if (facts.has(factKey)) continue;
      facts.set(factKey, {
        subjectKey,
        relation: statement.relation,
        objectKey,
        documentId: document.id,
        documentRevision: document.revision,
        statement: `${statement.subject} | ${statement.relation} | ${statement.object}`,
      });
      factCounts.set(subjectKey, (factCounts.get(subjectKey) ?? 0) + 1);
      factCounts.set(objectKey, (factCounts.get(objectKey) ?? 0) + 1);
    }
  }
  for (const document of ordered) {
    for (const name of document.concepts ?? [])
      if (surfaces.has(entityKey(name))) concepts.add(entityKey(name));
    for (const line of document.definitions ?? []) {
      const definition = parseEntityDefinitionLine(line);
      const key = definition ? entityKey(definition.term) : "";
      if (!definition || !surfaces.has(key)) continue;
      const list = definitions.get(key) ?? [];
      if (!list.some((item) => item.quote === definition.quote))
        list.push({ quote: definition.quote, documentId: document.id });
      definitions.set(key, list);
    }
  }
  for (const document of ordered) {
    const names = [document.title, document.externalId ?? ""].filter(Boolean);
    const named = names
      .map((name) => entityKey(name))
      .filter((key) => surfaces.has(key));
    for (const key of named)
      for (const alias of [...names, ...(document.aliases ?? [])])
        if (entityKey(alias) && entityKey(alias) !== key)
          addSurface(key, alias.trim());
  }
  const entities = [...surfaces]
    .map(([key, forms]): ProjectedEntity => {
      const [displayName, ...aliases] = forms;
      return {
        key,
        kind: concepts.has(key) ? "CONCEPT" : "ENTITY",
        definitions: definitions.get(key) ?? [],
        displayName: displayName ?? key,
        aliases,
        matchKeys: entityMatchKeys(forms),
        factCount: factCounts.get(key) ?? 0,
      };
    })
    .sort((left, right) =>
      left.key < right.key ? -1 : left.key > right.key ? 1 : 0,
    );
  return { entities, facts: [...facts.values()] };
}

const foldedText = (value: string): string =>
  value.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim();

/**
 * Whether a passage contains a definition quote verbatim, up to Unicode NFC,
 * case and whitespace. A quote that no passage contains is never shown.
 */
export function passageContainsQuote(passage: string, quote: string): boolean {
  const needle = foldedText(quote);
  return needle.length > 0 && foldedText(passage).includes(needle);
}

/**
 * Finds which entity names occur in a text as whole token sequences. Built
 * once per projection; matching is linear in the text's tokens.
 */
export class EntityMentionMatcher {
  private readonly byName = new Map<string, Set<string>>();
  private readonly longest: number;

  constructor(entities: readonly Pick<ProjectedEntity, "key" | "aliases">[]) {
    let longest = 0;
    for (const entity of entities) {
      for (const name of [entity.key, ...entity.aliases.map(entityKey)]) {
        if (!mentionableEntityKey(name)) continue;
        const owners = this.byName.get(name) ?? new Set<string>();
        owners.add(entity.key);
        this.byName.set(name, owners);
        longest = Math.max(longest, name.split(" ").length);
      }
    }
    this.longest = longest;
  }

  /** Keys of the entities a text mentions. */
  match(text: string): Set<string> {
    const found = new Set<string>();
    if (this.longest === 0) return found;
    const tokens = entityNameTokens(text);
    for (let start = 0; start < tokens.length; start += 1) {
      let phrase = "";
      for (
        let length = 1;
        length <= this.longest && start + length <= tokens.length;
        length += 1
      ) {
        phrase =
          length === 1
            ? tokens[start]!
            : `${phrase} ${tokens[start + length - 1]}`;
        const owners = this.byName.get(phrase);
        if (owners) for (const owner of owners) found.add(owner);
      }
    }
    return found;
  }
}

/** Keys used to fetch candidate entities for a query. */
export function queryEntityMatchKeys(query: string): string[] {
  return entityMatchKeys([query]);
}

export interface EntityLinkCandidate {
  entityId: string;
  scopeId: string;
  names: readonly string[];
  /** Units that mention the entity; rarer entities are more specific. */
  mentionCount: number;
}

export interface LinkedEntity {
  entityId: string;
  scopeId: string;
  /** Share of the best name's tokens the query contains (0..1]. */
  coverage: number;
  /** Seed weight: coverage times specificity. */
  weight: number;
}

export interface EntityLinkPolicy {
  /** Lowest name coverage that links an entity. */
  minimumCoverage: number;
  maxSeedEntities: number;
}

export const DEFAULT_ENTITY_LINK_POLICY: EntityLinkPolicy = Object.freeze({
  minimumCoverage: 0.6,
  maxSeedEntities: 8,
});

/** Weight of a token matched only by its stem. */
const STEM_MATCH_WEIGHT = 0.75;

/**
 * Links a query to entity nodes by their names and aliases. A name's coverage
 * is the share of its tokens the query contains (a token matched only by its
 * stem counts 0.75). Specificity `1/ln(e + mentions)` favours entities that
 * few passages mention, as node specificity does in HippoRAG.
 */
export function linkQueryEntities(
  query: string,
  candidates: readonly EntityLinkCandidate[],
  policy: Partial<EntityLinkPolicy> = {},
): LinkedEntity[] {
  const minimumCoverage =
    policy.minimumCoverage ?? DEFAULT_ENTITY_LINK_POLICY.minimumCoverage;
  const maxSeeds =
    policy.maxSeedEntities ?? DEFAULT_ENTITY_LINK_POLICY.maxSeedEntities;
  if (!(minimumCoverage > 0 && minimumCoverage <= 1))
    throw new Error("minimumCoverage must be greater than 0 and at most 1");
  if (!Number.isInteger(maxSeeds) || maxSeeds < 1 || maxSeeds > 100)
    throw new Error("maxSeedEntities must be an integer between 1 and 100");
  const queryTokens = new Set(entityNameTokens(query));
  const queryStems = new Set([...queryTokens].map(stem));
  const linked: LinkedEntity[] = [];
  for (const candidate of candidates) {
    let coverage = 0;
    for (const name of candidate.names) {
      const tokens = entityNameTokens(name);
      if (tokens.length === 0) continue;
      const matched = tokens.reduce(
        (sum, token) =>
          sum +
          (queryTokens.has(token)
            ? 1
            : queryStems.has(stem(token))
              ? STEM_MATCH_WEIGHT
              : 0),
        0,
      );
      coverage = Math.max(coverage, matched / tokens.length);
    }
    if (coverage < minimumCoverage) continue;
    const specificity =
      1 / Math.log(Math.E + Math.max(0, candidate.mentionCount));
    linked.push({
      entityId: candidate.entityId,
      scopeId: candidate.scopeId,
      coverage,
      weight: coverage * specificity,
    });
  }
  return linked
    .sort(
      (left, right) =>
        right.weight - left.weight || (left.entityId < right.entityId ? -1 : 1),
    )
    .slice(0, maxSeeds);
}

export interface EntityGraphFact {
  subjectEntityId: string;
  objectEntityId: string;
  scopeId: string;
}

export interface EntityGraphMention {
  entityId: string;
  unitId: string;
  documentId: string;
  scopeId: string;
}

export interface EntityGraphPassageSeed {
  unitId: string;
  documentId: string;
  scopeId: string;
  weight: number;
}

/** An entity mentioned by a directly retrieved passage. */
export interface PassageEntityMention {
  entityId: string;
  scopeId: string;
  mentionCount: number;
  /** 1-based rank of the passage that mentions it. */
  passageRank: number;
}

/**
 * Turns entities of the best direct passages into graph seeds, so a walk can
 * reach a bridging entity the question never names. An entity keeps its best
 * passage: weight is 1/rank times the specificity used for query entities
 * (1/ln(e + mentions)). The set is scaled to `share` of `referenceWeight`,
 * the total weight of the entities linked from the question (1 when none).
 */
export function passageEntitySeeds(
  mentions: readonly PassageEntityMention[],
  options: {
    share: number;
    referenceWeight: number;
    maxEntities: number;
    excludeEntityIds?: ReadonlySet<string>;
  },
): LinkedEntity[] {
  if (!(options.share > 0)) return [];
  const best = new Map<string, LinkedEntity>();
  for (const mention of mentions) {
    if (options.excludeEntityIds?.has(mention.entityId)) continue;
    const weight =
      1 /
      Math.max(1, mention.passageRank) /
      Math.log(Math.E + Math.max(0, mention.mentionCount));
    const current = best.get(mention.entityId);
    if (!current || weight > current.weight)
      best.set(mention.entityId, {
        entityId: mention.entityId,
        scopeId: mention.scopeId,
        coverage: 0,
        weight,
      });
  }
  const selected = [...best.values()]
    .sort(
      (left, right) =>
        right.weight - left.weight || (left.entityId < right.entityId ? -1 : 1),
    )
    .slice(0, options.maxEntities);
  const total = selected.reduce((sum, seed) => sum + seed.weight, 0);
  if (!(total > 0)) return [];
  const target =
    options.share * (options.referenceWeight > 0 ? options.referenceWeight : 1);
  return selected.map((seed) => ({
    ...seed,
    weight: (seed.weight / total) * target,
  }));
}

export interface EntityGraphRankingPolicy {
  /** PPR restart probability; HippoRAG uses a damping of 0.5. */
  restartProbability: number;
  maxNodes: number;
  maxPassages: number;
  /**
   * Seed weight of each directly retrieved passage relative to the total
   * entity seed weight; 0 (default) seeds from linked entities only.
   */
  passageSeedWeight: number;
}

export const DEFAULT_ENTITY_GRAPH_RANKING_POLICY: EntityGraphRankingPolicy =
  Object.freeze({
    restartProbability: 0.5,
    maxNodes: 10000,
    maxPassages: 50,
    passageSeedWeight: 0,
  });

export interface EntityGraphPassageCandidate {
  unitId: string;
  documentId: string;
  scopeId: string;
  score: number;
  rank: number;
}

export interface EntityGraphRankingResult {
  candidates: EntityGraphPassageCandidate[];
  converged: boolean;
  nodeCount: number;
  edgeCount: number;
}

const ENTITY_DOMAIN = "ENTITY";
const entityNode = (id: string) => `entity:${id}`;
const unitNode = (id: string) => `unit:${id}`;

/**
 * Personalized PageRank over the entity–fact–passage graph. Facts link their
 * two entities and mentions link an entity to a passage, both in each
 * direction. Every node carries its vault as scope; `personalizedPageRank`
 * fails closed on an edge between scopes. Only passage nodes are ranked.
 */
export function rankEntityGraphPassages(input: {
  seeds: readonly LinkedEntity[];
  facts: readonly EntityGraphFact[];
  mentions: readonly EntityGraphMention[];
  passageSeeds?: readonly EntityGraphPassageSeed[];
  policy?: Partial<EntityGraphRankingPolicy>;
  shouldCancel?: () => boolean;
}): EntityGraphRankingResult {
  const policy = { ...DEFAULT_ENTITY_GRAPH_RANKING_POLICY, ...input.policy };
  if (!(policy.passageSeedWeight >= 0 && policy.passageSeedWeight <= 1))
    throw new Error("passageSeedWeight must be between 0 and 1");
  if (
    !Number.isInteger(policy.maxPassages) ||
    policy.maxPassages < 1 ||
    policy.maxPassages > 1000
  )
    throw new Error("maxPassages must be an integer between 1 and 1000");
  const nodes = new Map<string, PersonalizedPageRankNode>();
  const units = new Map<string, { documentId: string; scopeId: string }>();
  const addNode = (id: string, scopeId: string): void => {
    const existing = nodes.get(id);
    if (existing && existing.scopeId !== scopeId)
      throw new Error("PPR_SCOPE_VIOLATION");
    nodes.set(id, { id, scopeId, graphDomain: ENTITY_DOMAIN });
  };
  for (const seed of input.seeds)
    addNode(entityNode(seed.entityId), seed.scopeId);
  const factWeights = new Map<string, PersonalizedPageRankEdge>();
  const addEdge = (
    from: string,
    to: string,
    scopeId: string,
    relation: string,
  ): void => {
    const key = `${from}\u0000${to}\u0000${relation}`;
    const current = factWeights.get(key);
    factWeights.set(key, {
      fromNodeId: from,
      toNodeId: to,
      scopeId,
      relation,
      weight: (current?.weight ?? 0) + 1,
    });
  };
  for (const fact of input.facts) {
    const subject = entityNode(fact.subjectEntityId);
    const object = entityNode(fact.objectEntityId);
    addNode(subject, fact.scopeId);
    addNode(object, fact.scopeId);
    addEdge(subject, object, fact.scopeId, "FACT");
    addEdge(object, subject, fact.scopeId, "FACT");
  }
  for (const mention of input.mentions) {
    const entity = entityNode(mention.entityId);
    const unit = unitNode(mention.unitId);
    addNode(entity, mention.scopeId);
    addNode(unit, mention.scopeId);
    units.set(mention.unitId, {
      documentId: mention.documentId,
      scopeId: mention.scopeId,
    });
    addEdge(entity, unit, mention.scopeId, "MENTIONS");
    addEdge(unit, entity, mention.scopeId, "MENTIONS");
  }
  const seedWeights = input.seeds.map((seed) => ({
    nodeId: entityNode(seed.entityId),
    weight: seed.weight,
  }));
  const entityTotal = seedWeights.reduce((sum, seed) => sum + seed.weight, 0);
  if (policy.passageSeedWeight > 0 && entityTotal > 0) {
    for (const seed of input.passageSeeds ?? []) {
      if (!(seed.weight > 0)) continue;
      const id = unitNode(seed.unitId);
      addNode(id, seed.scopeId);
      units.set(seed.unitId, {
        documentId: seed.documentId,
        scopeId: seed.scopeId,
      });
      seedWeights.push({
        nodeId: id,
        weight: entityTotal * policy.passageSeedWeight * seed.weight,
      });
    }
  }
  const result = personalizedPageRank({
    nodes: [...nodes.values()],
    edges: [...factWeights.values()],
    seeds: seedWeights.filter((seed) => seed.weight > 0),
    policy: {
      restartProbability: policy.restartProbability,
      allowedGraphDomains: [ENTITY_DOMAIN],
      allowedRelations: [],
      maxNodes: policy.maxNodes,
      perScopeCap: 5000,
      minimumScore: 0,
    },
    ...(input.shouldCancel ? { shouldCancel: input.shouldCancel } : {}),
  });
  const candidates = result.candidates
    .filter(
      (candidate) =>
        candidate.score > 0 && candidate.nodeId.startsWith("unit:"),
    )
    .slice(0, policy.maxPassages)
    .map((candidate, index) => {
      const unitId = candidate.nodeId.slice("unit:".length);
      const unit = units.get(unitId)!;
      return {
        unitId,
        documentId: unit.documentId,
        scopeId: unit.scopeId,
        score: candidate.score,
        rank: index + 1,
      };
    });
  return {
    candidates,
    converged: result.converged,
    nodeCount: result.nodeCount,
    edgeCount: result.edgeCount,
  };
}
