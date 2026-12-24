/** The parts of a knowledge profile that the console changes. */
export interface Profile {
  version: string;
  knowledgeKinds: Record<string, object>;
  relationTypes: Record<string, { from: string[]; to: string[] }>;
}

/** The name people give, as the profile writes names: ascii and hyphens. */
export const profileName = (name: string): string =>
  name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^[^a-z]+|-+$/gu, "")
    .slice(0, 60);

/**
 * Versions that come from the console count up from the one in use, past those
 * that were tried and not used.
 */
function nextVersion(version: string, taken: readonly string[]): string {
  const [base] = version.split("+");
  let number = Number(version.split("+")[1] ?? 0) + 1;
  while (taken.includes(`${base}+${number}`)) number += 1;
  return `${base}+${number}`;
}

/** The profile with one more kind, handled like one it has; null if it cannot. */
export function withKind<P extends Profile>(
  profile: P,
  name: string,
  like: string,
  taken: readonly string[] = [],
): P | null {
  const kind = profileName(name);
  const model = Object.hasOwn(profile.knowledgeKinds, like)
    ? profile.knowledgeKinds[like]
    : undefined;
  if (!kind || !model || Object.hasOwn(profile.knowledgeKinds, kind))
    return null;
  return {
    ...profile,
    version: nextVersion(profile.version, taken),
    knowledgeKinds: { ...profile.knowledgeKinds, [kind]: model },
  };
}

/** The profile with one more relation, between any two of its kinds. */
export function withRelation<P extends Profile>(
  profile: P,
  name: string,
  taken: readonly string[] = [],
): P | null {
  const relation = profileName(name).replaceAll("-", "_");
  if (!relation || Object.hasOwn(profile.relationTypes, relation)) return null;
  const kinds = Object.keys(profile.knowledgeKinds);
  return {
    ...profile,
    version: nextVersion(profile.version, taken),
    relationTypes: {
      ...profile.relationTypes,
      [relation]: {
        from: kinds,
        to: kinds,
        symmetric: false,
        evidenceRequired: false,
      },
    },
  };
}
