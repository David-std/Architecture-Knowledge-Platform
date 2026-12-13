const VAULT_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * The scope every knowledge retrieval query enforces in SQL: one space, its
 * vaults, the permitted document paths, raw-source grants, the search mode,
 * the lifecycles a mode may see and the caller's trust floor.
 */
export interface KnowledgeRetrievalScope {
  readonly spaceId: string;
  /** Vault UUIDs. The vault predicate inlines them, so each must be a UUID. */
  readonly vaultIds: readonly string[];
  /** Search mode; RAW_ONLY, COMPILED_ONLY and SOURCE_BACKED filter layers. */
  readonly mode?: string | undefined;
  /** Lowest trust rank admitted: 0 UNVERIFIED to 3 ATTESTED. */
  readonly minimumTrustRank: number;
  /** jsonb `[{vault_id,path_prefix}]` of the document paths the caller may read. */
  readonly documentScopeJson: string;
  /**
   * jsonb `[{vault_id,path_prefix}]` of raw-source grants, or null when no
   * outer authorization boundary resolved them.
   */
  readonly rawAuthorizationJson: string | null;
}

/** SQL predicates over one scope, shared by the retrieval channel queries. */
export function knowledgeRetrievalScopeSql(scope: KnowledgeRetrievalScope) {
  const vaultIds = scope.vaultIds;
  if (vaultIds.some((id) => !VAULT_ID_PATTERN.test(id))) {
    throw new Error("INVALID_VAULT_ID");
  }
  const minimumTrust = scope.minimumTrustRank;
  if (!Number.isSafeInteger(minimumTrust)) {
    throw new Error("INVALID_MINIMUM_TRUST_RANK");
  }
  const vaultFilter = (alias = "") =>
    vaultIds.length === 0
      ? ""
      : `and ${alias}vault_id=any(array[${vaultIds
          .map((id) => `'${id}'::uuid`)
          .join(",")}])`;
  const documentScopeClause = (alias: string, parameter: number) => `
    and exists (
      select 1
        from jsonb_to_recordset($${parameter}::jsonb)
          as permitted(vault_id uuid,path_prefix text)
       where permitted.vault_id=${alias}vault_id
         and (
           permitted.path_prefix is null
           or ${alias}path=permitted.path_prefix
           or starts_with(${alias}path,permitted.path_prefix || '/')
         )
    )`;
  const rawAuthorizationClause = (alias: string, parameter: number) => {
    const parameterRef = "$" + String(parameter);
    return `and (
      ${parameterRef}::jsonb is null
      or not (${alias}layer='resource' or ${alias}type='raw-resource')
      or exists(
        select 1
          from jsonb_to_recordset(
            coalesce(${parameterRef}::jsonb,'[]'::jsonb)
          ) as raw_scope(vault_id uuid,path_prefix text)
         where raw_scope.vault_id=${alias}vault_id
           and (
             raw_scope.path_prefix is null
             or ${alias}path=raw_scope.path_prefix
             or starts_with(${alias}path,raw_scope.path_prefix || '/')
           )
      )
    )`;
  };
  const modeClause = (alias = "") =>
    scope.mode === "RAW_ONLY"
      ? `and (${alias}layer='resource' or ${alias}type='raw-resource')`
      : scope.mode === "COMPILED_ONLY"
        ? `and ${alias}layer not in ('resource','source') and ${alias}type<>'raw-resource'`
        : scope.mode === "SOURCE_BACKED"
          ? `and not (${alias}layer='resource' or ${alias}type='raw-resource')`
          : "";
  // A superseded edition stays retrievable while it is published, so a
  // question about that edition can be answered. Evidence admission accepts
  // only ACTIVE units, so it is never admitted evidence: it is returned as an
  // exploratory hit carrying its SUPERSEDED lifecycle.
  const lifecycleClause =
    scope.mode === "DRAFT_INCLUDED"
      ? "in ('ACTIVE','DISPUTED','SUPERSEDED','DRAFT')"
      : "in ('ACTIVE','DISPUTED','SUPERSEDED')";
  const trustClause = (alias = "") =>
    `(case ${alias}trust_tier ` +
    "when 'UNVERIFIED' then 0 " +
    "when 'MACHINE_SUPPORTED' then 1 " +
    "when 'HUMAN_REVIEWED' then 2 " +
    "when 'ATTESTED' then 3 else -1 end) " +
    `>= ${minimumTrust}`;
  return {
    vaultFilter,
    documentScopeClause,
    rawAuthorizationClause,
    modeClause,
    lifecycleClause,
    trustClause,
  };
}
