/**
 * Edges between documents that name the same entity, read from the approved
 * `entity_relations` frontmatter ("subject | relation | object"). The index is
 * rebuilt from Git, so removing a relation in review removes its edge and the
 * order in which documents were published does not matter.
 */
export interface EntityRelationDocument {
  id: string;
  relations: readonly string[];
}

export interface SharedEntityEdge {
  fromId: string;
  toId: string;
  /** What the two documents share: an entity, or a term with its relation. */
  shared: string[];
}

/** A name in more documents than this identifies the corpus, not a relation. */
export const MAX_DOCUMENTS_PER_ENTITY = 8;

const folded = (value: string): string =>
  value
    .normalize("NFC")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .replace(/^[\s.,;:]+|[\s.,;:]+$/gu, "");

/**
 * Two documents are linked when one's entity is the subject in both or the
 * subject in one and the object in the other, or when both state the same
 * relation to the same object. A shared bare object is not enough: two
 * documents that both mention "20%" are not related by it.
 */
export function sharedEntityEdges(
  documents: readonly EntityRelationDocument[],
): SharedEntityEdge[] {
  const names = new Map<string, Map<string, boolean>>();
  const facts = new Map<string, Set<string>>();
  for (const document of documents) {
    for (const line of document.relations) {
      const [subject, relation, object, ...rest] = line
        .split("|")
        .map((part) => folded(part));
      if (!subject || !relation || !object || rest.length) continue;
      const subjects = names.get(subject) ?? new Map<string, boolean>();
      subjects.set(document.id, true);
      names.set(subject, subjects);
      const objects = names.get(object) ?? new Map<string, boolean>();
      objects.set(document.id, objects.get(document.id) ?? false);
      names.set(object, objects);
      const fact = `${relation} | ${object}`;
      facts.set(fact, (facts.get(fact) ?? new Set()).add(document.id));
    }
  }
  const edges = new Map<string, SharedEntityEdge>();
  const link = (left: string, right: string, shared: string): void => {
    const [fromId, toId] = left < right ? [left, right] : [right, left];
    const key = `${fromId}:${toId}`;
    const edge = edges.get(key) ?? { fromId, toId, shared: [] };
    if (!edge.shared.includes(shared)) edge.shared.push(shared);
    edges.set(key, edge);
  };
  for (const [name, holders] of names) {
    if (holders.size > MAX_DOCUMENTS_PER_ENTITY) continue;
    const entries = [...holders];
    for (const [index, [left, leftSubject]] of entries.entries())
      for (const [right, rightSubject] of entries.slice(index + 1))
        if (leftSubject || rightSubject) link(left, right, name);
  }
  for (const [fact, holders] of facts) {
    if (holders.size > MAX_DOCUMENTS_PER_ENTITY) continue;
    const ids = [...holders];
    for (const [index, left] of ids.entries())
      for (const right of ids.slice(index + 1)) link(left, right, fact);
  }
  return [...edges.values()].sort((a, b) =>
    `${a.fromId}:${a.toId}`.localeCompare(`${b.fromId}:${b.toId}`),
  );
}
