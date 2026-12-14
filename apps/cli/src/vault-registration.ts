/**
 * Builds the POST /v1/vaults body for `akp vault register`. The API validates
 * it against `VaultRegistration`, resolves `localPath` on the node and records
 * the registering principal as owner.
 */
export function vaultRegistrationRequest(options: {
  vaultKey: string;
  name: string;
  spaceId: string;
  localPath: string;
  gitRepository?: string | undefined;
  visibility: "PRIVATE" | "TEAM" | "CENTRAL";
  defaultBranch: string;
  contentRoot: string[];
  sourceRoot: string[];
  evalPack: string;
}): Record<string, unknown> {
  return {
    vaultKey: options.vaultKey,
    name: options.name,
    spaceId: options.spaceId,
    visibility: options.visibility,
    gitRepository: options.gitRepository ?? null,
    defaultBranch: options.defaultBranch,
    localPath: options.localPath,
    contentRoots: options.contentRoot,
    sourceRoots: options.sourceRoot,
    evalPack: {
      name: options.evalPack,
      version: "1",
      enabled: true,
      criticalCases: [],
    },
  };
}
