module.exports = {
  forbidden: [
    {
      name: "domain-must-not-depend-on-infrastructure",
      from: { path: "^packages/domain" },
      to: {
        path: "^(apps|packages/(postgres|git-store|object-store|retrieval))",
      },
    },
    {
      name: "contracts-must-stay-independent",
      from: { path: "^packages/contracts" },
      to: {
        path: "^(apps|packages/(application|postgres|git-store|object-store))",
      },
    },
    {
      // The `akp` client reaches the node only through the authenticated
      // API. Direct database or vault-importer access belongs to the
      // `akp-operator` entry point under apps/cli/src/operator.
      name: "cli-client-must-use-api",
      severity: "error",
      from: { path: "^apps/cli/src/(?!operator/)" },
      to: {
        path: "^(packages/(postgres|vault-importer|git-store|object-store)|node_modules/pg/|node_modules/\\.pnpm/pg@)",
      },
    },
    {
      name: "web-must-use-api",
      from: { path: "^apps/web" },
      to: { path: "^packages/(postgres|git-store|object-store)" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(^|/)(dist|\\.next|coverage)(/|$)" },
    tsConfig: { fileName: "tsconfig.base.json" },
    enhancedResolveOptions: { exportsFields: ["exports"] },
  },
};
